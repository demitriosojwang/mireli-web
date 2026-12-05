import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import * as daraja from "@/lib/daraja";
import { confirmAirportTransferPayment } from "@/lib/money";
import { getPassengerSession, normalizePhone } from "@/lib/session";
import { DriverError } from "@/lib/driver/errors";
import { casUpdateMany, MPESA_MACHINE } from "@/lib/state-machines";

type Params = { params: Promise<{ id: string }> };

function response(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const session = await getPassengerSession();
    if (!session) return response({ error: "Sign in to pay for your airport transfer." }, 401);
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const action = body?.action;
    let transfer = await db.airportTransfer.findFirst({
      where: { id, passengerId: session.id },
      include: { ledgerEntry: true },
    });
    if (!transfer) return response({ error: "Airport transfer not found." }, 404);
    if (action === "pay") {
      if (transfer.status !== "awaiting_payment" || transfer.ledgerEntry || transfer.pickupAt <= new Date()) {
        return response({ error: "This transfer is no longer awaiting payment." }, 409);
      }
      const phone = normalizePhone(String(body.phone || ""));
      if (!phone) return response({ error: "Enter a valid M-Pesa number (07XX or 2547XX)." }, 400);
      const attempt = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "AirportTransfer" WHERE "id" = ${id} FOR UPDATE`;
        const live = await tx.airportTransfer.findFirst({ where: { id, passengerId: session.id }, select: { status: true, fareAmount: true, pickupAt: true, ledgerEntry: { select: { id: true } } } });
        if (!live || live.status !== "awaiting_payment" || live.ledgerEntry || live.pickupAt <= new Date()) return { blocked: true as const };
        const existing = await tx.mpesaTransaction.findFirst({
          where: { airportTransferId: id, status: { in: ["pending", "stk_push_sent", "ambiguous"] } },
          orderBy: { createdAt: "desc" },
        });
        if (existing) return { blocked: false as const, transaction: existing, created: false as const };
        const transaction = await tx.mpesaTransaction.create({ data: {
          airportTransferId: id,
          phone,
          amount: live.fareAmount,
          checkoutRequestId: `${daraja.PAYMENT_INTENT_PREFIX}${randomUUID()}`,
          merchantRequestId: `intent-${randomUUID()}`,
          status: "pending",
        } });
        return { blocked: false as const, transaction, created: true as const };
      });
      if (attempt.blocked) return response({ error: "This transfer has expired or has already been paid." }, 409);
      if (!attempt.created) {
        const unresolved = daraja.isPaymentIntentId(attempt.transaction.checkoutRequestId) || attempt.transaction.status === "ambiguous";
        return response({ ok: true, amount: attempt.transaction.amount, phone: attempt.transaction.phone, reused: true,
          paymentPending: unresolved || attempt.transaction.status === "pending",
          message: unresolved ? "An earlier M-Pesa request is still being checked. Do not start another payment." : undefined });
      }
      const transaction = attempt.transaction;
      const reference = `AIR-${id.slice(-10).toUpperCase()}`;
      const push = await daraja.stkPush(phone, transaction.amount, reference, transaction.id);
      if (!push.ok || !push.checkoutRequestId) {
        const uncertain = push.responseCode === daraja.RESULT_CODES.TIMEOUT || push.ok;
        await casUpdateMany("mpesaTransaction", { id: transaction.id }, MPESA_MACHINE, "pending", uncertain ? "ambiguous" : "failed", {
          resultCode: push.responseCode, resultDesc: push.responseDescription,
        });
        if (uncertain) return response({ ok: true, paymentPending: true, amount: transaction.amount, phone,
          message: "The M-Pesa request may still be processing. Do not pay again; check your phone and verify shortly." });
        await audit({ actorId: session.id, actorName: session.name, actorRole: "passenger", action: "airport_payment.push_rejected",
          entity: "airport_transfer", entityId: id, metadata: { amount: transaction.amount, responseCode: push.responseCode } });
        return response({ error: push.responseDescription || "M-Pesa rejected the payment request." }, 400);
      }
      await casUpdateMany("mpesaTransaction", { id: transaction.id, checkoutRequestId: transaction.checkoutRequestId }, MPESA_MACHINE, "pending", "stk_push_sent", {
        checkoutRequestId: push.checkoutRequestId, merchantRequestId: push.merchantRequestId,
      });
      await audit({ actorId: session.id, actorName: session.name, actorRole: "passenger", action: "airport_payment.initiate",
        entity: "airport_transfer", entityId: id, metadata: { amount: transaction.amount, phone } });
      return response({ ok: true, amount: transaction.amount, phone });
    }

    if (action !== "verify") return response({ error: "Choose pay or verify." }, 400);
    if (transfer.ledgerEntry) {
      return response({ ok: true, alreadyConfirmed: true, receipt: transfer.ledgerEntry.mpesaReceipt, amount: transfer.fareAmount });
    }
    const transaction = await db.mpesaTransaction.findFirst({
      where: { airportTransferId: id, status: { in: ["stk_push_sent", "pending", "ambiguous"] } },
      orderBy: { createdAt: "desc" },
    });
    if (!transaction) {
      const confirmed = await db.mpesaTransaction.findFirst({ where: { airportTransferId: id, status: "confirmed" }, orderBy: { createdAt: "desc" } });
      if (confirmed) {
        await confirmAirportTransferPayment(id, { receipt: confirmed.mpesaReceipt || confirmed.checkoutRequestId, checkoutRequestId: confirmed.checkoutRequestId });
        return response({ ok: true, receipt: confirmed.mpesaReceipt || confirmed.checkoutRequestId, amount: transfer.fareAmount });
      }
      return response({ error: "Start the M-Pesa prompt before verifying payment." }, 409);
    }
    if (daraja.isPaymentIntentId(transaction.checkoutRequestId)) {
      return response({ error: "M-Pesa is still confirming this request. Do not pay again; check your phone shortly.", paymentPending: true }, 409);
    }
    const result = await daraja.queryStkResult(transaction.checkoutRequestId);
    if (result.pending) return response({ error: "Payment is not completed yet. Check your phone and try again shortly." }, 409);
    if (result.resultCode !== daraja.RESULT_CODES.SUCCESS || !result.mpesaReceipt) {
      const lost = await casUpdateMany("mpesaTransaction", { id: transaction.id }, MPESA_MACHINE, ["pending", "stk_push_sent", "ambiguous"], "failed", {
        resultCode: result.resultCode || daraja.RESULT_CODES.CANCELLED, resultDesc: result.resultDesc,
      });
      if (lost === 0) return response({ ok: true, paymentPending: false, message: "Payment was already confirmed." });
      return response({ error: result.resultDesc || "The M-Pesa prompt was not completed." }, 402);
    }
    const won = await casUpdateMany("mpesaTransaction", { id: transaction.id }, MPESA_MACHINE, ["pending", "stk_push_sent", "ambiguous"], "confirmed", {
      resultCode: result.resultCode, resultDesc: result.resultDesc, mpesaReceipt: result.mpesaReceipt, confirmedAt: new Date(),
    });
    if (won) await confirmAirportTransferPayment(id, { receipt: result.mpesaReceipt, checkoutRequestId: transaction.checkoutRequestId });
    return response({ ok: true, receipt: result.mpesaReceipt, amount: transfer.fareAmount });
  } catch (error) {
    if (error instanceof DriverError) return response({ error: error.message }, error.status);
    return response({ error: "Airport payment is temporarily unavailable." }, 503);
  }
}
