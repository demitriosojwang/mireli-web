/**
 * Payment for a quoted bespoke service request.
 *
 * Rides the shared M-Pesa rails (same MpesaTransaction table, same signed
 * callback, same reconciliation) and records the collection in the ledger:
 * passenger_collections debited, unsettled_fare_liability credited — the same
 * accounts every other passenger payment uses, because the cash is collected
 * before the service is delivered.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError } from "@/lib/driver/errors";
import * as daraja from "@/lib/daraja";
import { postJournal } from "@/lib/finance/ledger";
import { normalizePhone } from "@/lib/session";
import { casUpdateMany, MPESA_MACHINE } from "@/lib/state-machines";

const IN_PROGRESS_STATUSES = ["pending", "stk_push_sent", "ambiguous"] as const;

/** Record a confirmed payment for an accepted service request into the ledger. */
export async function confirmServiceRequestPayment(
  requestId: string,
  payment: { receipt: string; checkoutRequestId: string },
  occurredAt = new Date(),
): Promise<boolean> {
  const result = await db.$transaction(async (tx) => {
    const request = await tx.serviceRequest.findUnique({ where: { id: requestId } });
    if (!request) return null;
    const mpesa = await tx.mpesaTransaction.findUnique({
      where: { checkoutRequestId: payment.checkoutRequestId },
    });
    if (
      !mpesa ||
      mpesa.serviceRequestId !== request.id ||
      mpesa.amount !== request.quotedMinor ||
      mpesa.status !== "confirmed"
    ) {
      throw new DriverError(409, "SERVICE_PAYMENT_MISMATCH", "The confirmed payment does not match this request.");
    }
    if (request.paymentStatus === "paid") return { request, duplicate: true as const };
    if (request.status !== "accepted" || request.quotedMinor === null) {
      throw new DriverError(409, "REQUEST_NOT_ACCEPTED", "Accept the quote before paying.");
    }
    await postJournal(tx, {
      sourceKey: `service_request:collection:${request.id}`,
      kind: "collection",
      description: `Service request ${request.reference} collection`,
      actorId: "system",
      actorRole: "system",
      occurredAt,
      postings: [
        { account: "passenger_collections", direction: "debit", amountMinor: request.quotedMinor },
        { account: "unsettled_fare_liability", direction: "credit", amountMinor: request.quotedMinor },
      ],
    });
    const changed = await tx.serviceRequest.updateMany({
      where: { id: request.id, paymentStatus: "unpaid", status: "accepted" },
      data: { paymentStatus: "paid", paymentReference: payment.receipt, paidAt: occurredAt },
    });
    if (changed.count !== 1) {
      throw new DriverError(409, "REQUEST_STATE_CHANGED", "Refresh the request before confirming payment.");
    }
    return { request, duplicate: false as const };
  });
  if (!result) return false;
  if (!result.duplicate) {
    await audit({
      actorId: "system",
      actorName: "M-Pesa confirmation",
      actorRole: "system",
      action: "service_request.payment_confirmed",
      entity: "service_request",
      entityId: result.request.id,
      metadata: { receipt: payment.receipt, checkoutRequestId: payment.checkoutRequestId, amountMinor: result.request.quotedMinor },
    });
  }
  return true;
}

/** Start an STK push for the passenger's accepted, unpaid service request. */
export async function startServiceRequestPayment(input: {
  requestId: string;
  passengerId: string;
  phone: unknown;
}) {
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : "");
  if (!phone) {
    throw new DriverError(400, "INVALID_PHONE", "Enter a valid M-Pesa number (07XX or 2547XX).");
  }
  const attempt = await db.$transaction(async (tx) => {
    const request = await tx.serviceRequest.findFirst({
      where: { id: input.requestId, passengerId: input.passengerId },
    });
    if (!request) throw new DriverError(404, "NOT_FOUND", "Service request not found.");
    if (request.paymentStatus === "paid") return { paid: true as const };
    if (request.status !== "accepted" || request.quotedMinor === null) {
      throw new DriverError(409, "REQUEST_NOT_ACCEPTED", "Accept the quote before paying.");
    }
    const existing = await tx.mpesaTransaction.findFirst({
      where: { serviceRequestId: request.id, status: { in: [...IN_PROGRESS_STATUSES] } },
      orderBy: { createdAt: "desc" },
    });
    if (existing) return { blocked: false as const, request, transaction: existing, created: false as const };
    const transaction = await tx.mpesaTransaction.create({
      data: {
        serviceRequestId: request.id,
        phone,
        amount: request.quotedMinor,
        checkoutRequestId: `${daraja.PAYMENT_INTENT_PREFIX}${randomUUID()}`,
        merchantRequestId: `intent-${randomUUID()}`,
        status: "pending",
      },
    });
    return { blocked: false as const, request, transaction, created: true as const };
  });
  if ("paid" in attempt) return { ok: true, alreadyPaid: true };
  if (!attempt.created) {
    const existing = attempt.transaction;
    return {
      ok: true,
      amount: existing.amount,
      phone: existing.phone,
      reused: true,
      paymentPending: true,
      message: "An earlier M-Pesa request is still being checked. Do not start another payment.",
    };
  }
  const transaction = attempt.transaction;
  const push = await daraja.stkPush(phone, transaction.amount, attempt.request.reference, transaction.id);
  if (!push.ok || !push.checkoutRequestId) {
    const uncertain = push.responseCode === daraja.RESULT_CODES.TIMEOUT || push.ok;
    await casUpdateMany(
      "mpesaTransaction",
      { id: transaction.id },
      MPESA_MACHINE,
      "pending",
      uncertain ? "ambiguous" : "failed",
      { resultCode: push.responseCode, resultDesc: push.responseDescription },
    );
    throw new DriverError(400, "PAYMENT_REJECTED", push.responseDescription || "M-Pesa rejected the payment request.");
  }
  await casUpdateMany(
    "mpesaTransaction",
    { id: transaction.id, checkoutRequestId: transaction.checkoutRequestId },
    MPESA_MACHINE,
    "pending",
    "stk_push_sent",
    { checkoutRequestId: push.checkoutRequestId, merchantRequestId: push.merchantRequestId },
  );
  await audit({
    actorId: input.passengerId,
    actorName: "Passenger",
    actorRole: "passenger",
    action: "service_request.payment_initiate",
    entity: "service_request",
    entityId: attempt.request.id,
    metadata: { amount: transaction.amount, phone },
  });
  return { ok: true, amount: transaction.amount, phone };
}

/** Check the latest M-Pesa transaction for the request and confirm it if paid. */
export async function verifyServiceRequestPayment(input: { requestId: string; passengerId: string }) {
  const request = await db.serviceRequest.findFirst({
    where: { id: input.requestId, passengerId: input.passengerId },
  });
  if (!request) throw new DriverError(404, "NOT_FOUND", "Service request not found.");
  if (request.paymentStatus === "paid") {
    return { ok: true, alreadyConfirmed: true, receipt: request.paymentReference, amountMinor: request.quotedMinor };
  }
  const transaction = await db.mpesaTransaction.findFirst({
    where: { serviceRequestId: request.id },
    orderBy: { createdAt: "desc" },
  });
  if (!transaction) throw new DriverError(404, "NO_PAYMENT", "No payment has been started for this request.");
  if (transaction.status === "confirmed") {
    await confirmServiceRequestPayment(request.id, {
      receipt: transaction.mpesaReceipt || transaction.checkoutRequestId,
      checkoutRequestId: transaction.checkoutRequestId,
    });
    return { ok: true, receipt: transaction.mpesaReceipt, amountMinor: request.quotedMinor };
  }
  if (transaction.status === "failed") {
    throw new DriverError(402, "PAYMENT_FAILED", transaction.resultDesc || "The M-Pesa prompt was not completed.");
  }
  throw new DriverError(409, "PAYMENT_PENDING", "Waiting for M-Pesa to confirm the payment.");
}
