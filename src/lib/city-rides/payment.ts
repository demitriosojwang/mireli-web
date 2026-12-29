/**
 * City Ride M-Pesa payment flow.
 *
 * Uses the same MpesaTransaction table, signed callback and reconciliation
 * sweep as SGR and airport transfers. Only a confirmed provider transaction
 * whose booking id and amount match can call postCityRideCollection.
 */
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import * as daraja from "@/lib/daraja";
import { DriverError } from "@/lib/driver/errors";
import { normalizePhone } from "@/lib/session";
import { casUpdateMany, MPESA_MACHINE } from "@/lib/state-machines";
import { postCityRideCollection } from "./ledger";

const IN_PROGRESS_STATUSES = ["pending", "stk_push_sent", "ambiguous"];

/**
 * Record a confirmed M-Pesa payment against a City Ride booking and post the
 * collection journal. Safe to call twice with the same confirmed transaction.
 */
export async function confirmCityRidePayment(
  bookingId: string,
  payment: { receipt: string; checkoutRequestId: string },
  occurredAt = new Date(),
): Promise<boolean> {
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CityRideBooking" WHERE "id" = ${bookingId} FOR UPDATE`;
    const booking = await tx.cityRideBooking.findUnique({ where: { id: bookingId } });
    if (!booking) return null;
    const mpesa = await tx.mpesaTransaction.findUnique({
      where: { checkoutRequestId: payment.checkoutRequestId },
    });
    if (
      !mpesa ||
      mpesa.cityRideBookingId !== booking.id ||
      mpesa.amount !== booking.totalMinor ||
      mpesa.status !== "confirmed"
    ) {
      throw new DriverError(
        409,
        "CITY_RIDE_PAYMENT_MISMATCH",
        "The confirmed payment does not match this City Ride booking.",
      );
    }
    if (booking.paymentStatus === "paid") {
      return { booking, duplicate: true as const };
    }
    await postCityRideCollection(tx, {
      booking,
      paymentReference: payment.receipt,
      occurredAt,
      actorId: "system",
    });
    return { booking, duplicate: false as const };
  });
  if (!result) return false;
  if (!result.duplicate) {
    await audit({
      actorId: "system",
      actorName: "M-Pesa confirmation",
      actorRole: "system",
      action: "city_ride.payment_confirmed",
      entity: "city_ride_booking",
      entityId: result.booking.id,
      metadata: {
        receipt: payment.receipt,
        checkoutRequestId: payment.checkoutRequestId,
        amountMinor: result.booking.totalMinor,
        paymentReference: payment.receipt,
      },
    });
  }
  return true;
}

/** Start an STK push for a signed-in passenger's unpaid City Ride booking. */
export async function startCityRidePayment(input: {
  bookingId: string;
  passengerId: string;
  phone: unknown;
}) {
  const phone = normalizePhone(typeof input.phone === "string" ? input.phone : "");
  if (!phone) {
    throw new DriverError(400, "INVALID_PHONE", "Enter a valid M-Pesa number (07XX or 2547XX).");
  }
  const attempt = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CityRideBooking" WHERE "id" = ${input.bookingId} FOR UPDATE`;
    const booking = await tx.cityRideBooking.findFirst({
      where: { id: input.bookingId, passengerId: input.passengerId },
      select: { id: true, code: true, totalMinor: true, status: true, paymentStatus: true },
    });
    if (!booking) {
      throw new DriverError(404, "NOT_FOUND", "City Ride booking not found.");
    }
    if (booking.status !== "awaiting_payment" || booking.paymentStatus !== "unpaid") {
      return { blocked: true as const };
    }
    const existing = await tx.mpesaTransaction.findFirst({
      where: { cityRideBookingId: booking.id, status: { in: IN_PROGRESS_STATUSES } },
      orderBy: { createdAt: "desc" },
    });
    if (existing) return { blocked: false as const, transaction: existing, created: false as const };
    const transaction = await tx.mpesaTransaction.create({
      data: {
        cityRideBookingId: booking.id,
        phone,
        amount: booking.totalMinor,
        checkoutRequestId: `${daraja.PAYMENT_INTENT_PREFIX}${randomUUID()}`,
        merchantRequestId: `intent-${randomUUID()}`,
        status: "pending",
      },
    });
    return { blocked: false as const, booking, transaction, created: true as const };
  });

  if (attempt.blocked) {
    throw new DriverError(409, "BOOKING_NOT_PAYABLE", "This City Ride booking is not awaiting payment.");
  }
  if (!attempt.created) {
    const existing = attempt.transaction;
    const unresolved =
      daraja.isPaymentIntentId(existing.checkoutRequestId) || existing.status === "ambiguous";
    return {
      ok: true,
      amount: existing.amount,
      phone: existing.phone,
      reused: true,
      paymentPending: unresolved || existing.status === "pending",
      message:
        unresolved || existing.status === "pending"
          ? "An earlier M-Pesa request is still being checked. Do not start another payment."
          : undefined,
    };
  }

  const transaction = attempt.transaction;
  const push = await daraja.stkPush(phone, transaction.amount, attempt.booking.code, transaction.id);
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
    if (uncertain) {
      return {
        ok: true,
        paymentPending: true,
        amount: transaction.amount,
        phone,
        message:
          "The M-Pesa request may still be processing. Do not pay again; check your phone and verify shortly.",
      };
    }
    await audit({
      actorId: input.passengerId,
      actorName: "Passenger",
      actorRole: "passenger",
      action: "city_ride.payment_push_rejected",
      entity: "city_ride_booking",
      entityId: attempt.booking.id,
      metadata: {
        code: attempt.booking.code,
        amount: transaction.amount,
        responseCode: push.responseCode,
        desc: push.responseDescription,
      },
    });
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
    action: "city_ride.payment_initiate",
    entity: "city_ride_booking",
    entityId: attempt.booking.id,
    metadata: { code: attempt.booking.code, amount: transaction.amount, phone },
  });
  return { ok: true, amount: transaction.amount, phone };
}

/** A concurrent callback/verify won the transaction CAS; finish the ledger if it confirmed. */
async function finishConfirmedRace(
  bookingId: string,
  amountMinor: number,
  transaction: { checkoutRequestId: string },
) {
  const current = await db.mpesaTransaction.findUnique({
    where: { checkoutRequestId: transaction.checkoutRequestId },
  });
  if (current?.status === "confirmed") {
    const receipt = current.mpesaReceipt || current.checkoutRequestId;
    await confirmCityRidePayment(bookingId, { receipt, checkoutRequestId: current.checkoutRequestId });
    return { ok: true as const, receipt, amountMinor, status: "confirmed" };
  }
  if (current?.status === "failed") {
    throw new DriverError(402, "PAYMENT_FAILED", current.resultDesc || "The M-Pesa prompt was not completed.");
  }
  return null;
}

/** Poll Daraja after the passenger acts on the STK prompt. */
export async function verifyCityRidePayment(input: { bookingId: string; passengerId: string }) {
  const booking = await db.cityRideBooking.findFirst({
    where: { id: input.bookingId, passengerId: input.passengerId },
  });
  if (!booking) {
    throw new DriverError(404, "NOT_FOUND", "City Ride booking not found.");
  }
  if (booking.paymentStatus === "paid") {
    return {
      ok: true,
      alreadyConfirmed: true,
      receipt: booking.paymentReference,
      amountMinor: booking.totalMinor,
      status: booking.status,
    };
  }
  const transaction = await db.mpesaTransaction.findFirst({
    where: { cityRideBookingId: booking.id, status: { in: IN_PROGRESS_STATUSES } },
    orderBy: { createdAt: "desc" },
  });
  if (!transaction) {
    const confirmed = await db.mpesaTransaction.findFirst({
      where: { cityRideBookingId: booking.id, status: "confirmed" },
      orderBy: { createdAt: "desc" },
    });
    if (confirmed) {
      await confirmCityRidePayment(booking.id, {
        receipt: confirmed.mpesaReceipt || confirmed.checkoutRequestId,
        checkoutRequestId: confirmed.checkoutRequestId,
      });
      return {
        ok: true,
        receipt: confirmed.mpesaReceipt || confirmed.checkoutRequestId,
        amountMinor: booking.totalMinor,
        status: "confirmed",
      };
    }
    throw new DriverError(409, "PAYMENT_NOT_STARTED", "Start the M-Pesa prompt before verifying payment.");
  }
  if (daraja.isPaymentIntentId(transaction.checkoutRequestId)) {
    throw new DriverError(
      409,
      "PAYMENT_PENDING",
      "M-Pesa is still confirming this request. Do not pay again; check your phone shortly.",
    );
  }
  const result = await daraja.queryStkResult(transaction.checkoutRequestId);
  if (result.pending) {
    throw new DriverError(
      409,
      "PAYMENT_PENDING",
      "Payment not completed yet — check your phone and try again in a moment.",
    );
  }
  if (result.resultCode !== daraja.RESULT_CODES.SUCCESS || !result.mpesaReceipt) {
    const lost = await casUpdateMany(
      "mpesaTransaction",
      { id: transaction.id },
      MPESA_MACHINE,
      IN_PROGRESS_STATUSES,
      "failed",
      {
        resultCode: result.resultCode || daraja.RESULT_CODES.CANCELLED,
        resultDesc: result.resultDesc,
      },
    );
    if (lost === 0) {
      const settled = await finishConfirmedRace(booking.id, booking.totalMinor, transaction);
      if (settled) return settled;
      throw new DriverError(402, "PAYMENT_FAILED", result.resultDesc || "The M-Pesa prompt was not completed.");
    }
    throw new DriverError(402, "PAYMENT_FAILED", result.resultDesc || "The M-Pesa prompt was not completed.");
  }
  const won = await casUpdateMany(
    "mpesaTransaction",
    { id: transaction.id },
    MPESA_MACHINE,
    IN_PROGRESS_STATUSES,
    "confirmed",
    {
      resultCode: result.resultCode,
      resultDesc: result.resultDesc,
      mpesaReceipt: result.mpesaReceipt,
      confirmedAt: new Date(),
    },
  );
  if (won === 0) {
    const settled = await finishConfirmedRace(booking.id, booking.totalMinor, transaction);
    if (settled) return settled;
    throw new DriverError(409, "PAYMENT_PENDING", "Payment result is still being checked. Verify again shortly.");
  }
  await confirmCityRidePayment(booking.id, {
    receipt: result.mpesaReceipt,
    checkoutRequestId: transaction.checkoutRequestId,
  });
  return {
    ok: true,
    receipt: result.mpesaReceipt,
    amountMinor: booking.totalMinor,
    status: "confirmed",
  };
}
