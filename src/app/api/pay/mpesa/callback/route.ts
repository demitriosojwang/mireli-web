import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { confirmAirportTransferPayment, confirmBookingPayment } from "@/lib/money";
import { confirmCityRidePayment } from "@/lib/city-rides/payment";
import { confirmServiceRequestPayment } from "@/lib/bespoke/payment";
import { isPaymentIntentId, RESULT_CODES, verifyCallbackToken } from "@/lib/daraja";
import { casUpdateMany, MPESA_MACHINE } from "@/lib/state-machines";

/**
 * Safaricom Daraja → STK Push result webhook (CallBackURL).
 *
 * Public by necessity — Daraja's servers call it. It is idempotent: the
 * CheckoutRequestID identifies the transaction, terminal states are never
 * overwritten, and the customer-facing confirmation also happens through the
 * verify button / nightly sweep, so a lost or duplicated webhook is harmless.
 *
 * Daraja requires a 200 with ResultCode 0 — anything else makes it retry.
 */

interface StkCallbackItem {
  Name: string;
  Value?: string | number;
}

interface StkCallbackBody {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number | string;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: StkCallbackItem[] };
    };
  };
}

function meta(items: StkCallbackItem[] | undefined, name: string): string | undefined {
  const hit = items?.find((i) => i.Name === name);
  return hit?.Value !== undefined ? String(hit.Value) : undefined;
}

export async function POST(req: NextRequest) {
  const accepted = NextResponse.json({ ResultCode: 0, ResultDesc: "Accepted" });
  const intentId = req.nextUrl.searchParams.get("intent");
  if (!verifyCallbackToken("stk", req.nextUrl.searchParams.get("mireli_token"))) {
    return NextResponse.json({ error: "Invalid callback authorization" }, { status: 401 });
  }
  try {
    const body = (await req.json().catch(() => ({}))) as StkCallbackBody;
    const cb = body.Body?.stkCallback;
    if (!cb?.CheckoutRequestID) return accepted;

    let tx = await db.mpesaTransaction.findUnique({ where: { checkoutRequestId: cb.CheckoutRequestID } });
    if (!tx && intentId) {
      const candidate = await db.mpesaTransaction.findUnique({ where: { id: intentId } });
      if (
        candidate &&
        isPaymentIntentId(candidate.checkoutRequestId) &&
        ["pending", "ambiguous"].includes(candidate.status)
      ) {
        await db.mpesaTransaction.updateMany({
          where: { id: candidate.id, checkoutRequestId: candidate.checkoutRequestId, status: { in: ["pending", "ambiguous"] } },
          data: {
            checkoutRequestId: cb.CheckoutRequestID,
            merchantRequestId: cb.MerchantRequestID || candidate.merchantRequestId,
          },
        });
        // If the payment route just stored the provider ID, this lookup still
        // succeeds; if it did not, the correlation update above makes it succeed.
        tx = await db.mpesaTransaction.findUnique({ where: { checkoutRequestId: cb.CheckoutRequestID } });
      }
    }
    if (!tx || ["confirmed", "failed"].includes(tx.status)) return accepted; // already terminal

    const code = String(cb.ResultCode ?? "");
    if (code === RESULT_CODES.SUCCESS) {
      const receipt = meta(cb.CallbackMetadata?.Item, "MpesaReceiptNumber");
      // CAS: only a non-terminal transaction may move to confirmed. A late
      // duplicate/failed callback can never overwrite a confirmed payment.
      const won = await casUpdateMany(
        "mpesaTransaction",
        { id: tx.id },
        MPESA_MACHINE,
        ["pending", "stk_push_sent", "ambiguous"],
        "confirmed",
        {
          resultCode: code,
          resultDesc: cb.ResultDesc || "The service request is processed successfully.",
          mpesaReceipt: receipt || tx.mpesaReceipt,
          confirmedAt: new Date(),
        },
      );
      if (won === 0) return accepted; // raced: another callback already settled it
      const payment = {
        receipt: receipt || tx.mpesaReceipt || tx.checkoutRequestId,
        checkoutRequestId: tx.checkoutRequestId,
      };
      if (tx.bookingId) await confirmBookingPayment(tx.bookingId, payment);
      else if (tx.airportTransferId) await confirmAirportTransferPayment(tx.airportTransferId, payment);
      else if (tx.cityRideBookingId) await confirmCityRidePayment(tx.cityRideBookingId, payment);
      else if (tx.serviceRequestId) await confirmServiceRequestPayment(tx.serviceRequestId, payment);
      await audit({
        actorId: "system",
        actorName: "Daraja Webhook",
        actorRole: "system",
        action: "payment.webhook_confirmed",
        entity: "mpesa_transaction",
        entityId: tx.id,
        metadata: { checkoutRequestId: tx.checkoutRequestId, receipt, amount: tx.amount },
      });
    } else {
      // CAS: same guard on the failure path — never clobber a confirmation.
      const won = await casUpdateMany(
        "mpesaTransaction",
        { id: tx.id },
        MPESA_MACHINE,
        ["pending", "stk_push_sent", "ambiguous"],
        "failed",
        {
          resultCode: code,
          resultDesc: cb.ResultDesc || "Payment not completed",
        },
      );
      if (won === 0) return accepted; // raced: it was confirmed meanwhile
      await audit({
        actorId: "system",
        actorName: "Daraja Webhook",
        actorRole: "system",
        action: "payment.webhook_failed",
        entity: "mpesa_transaction",
        entityId: tx.id,
        metadata: { checkoutRequestId: tx.checkoutRequestId, resultCode: code, desc: cb.ResultDesc },
      });
    }
  } catch {
    // Never 500 — Daraja retries on failure and we don't want duplicate storms.
  }
  return accepted;
}
