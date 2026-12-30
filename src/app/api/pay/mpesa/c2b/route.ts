import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { confirmBookingPayment } from "@/lib/money";
import { confirmCityRidePayment } from "@/lib/city-rides/payment";
import { resolveDaraja, RESULT_CODES, generateMpesaReceipt, verifyCallbackToken } from "@/lib/daraja";

type CityRideC2bBody = {
  TransID?: string;
  TransTime?: string;
  TransAmount?: string | number;
  MSISDN?: string;
};

/**
 * City Ride Paybill confirmations: BillRefNumber is the City Ride booking
 * code (CR-XXXXXXXX). Amounts on City Ride bookings are stored in minor units,
 * so the shilling amount received from Daraja is converted before comparing.
 * Only an exact amount against an unpaid booking confirms it; everything else
 * is stored as a finance-review exception and audited.
 */
async function handleCityRideC2b(
  cityRideId: string,
  transId: string,
  body: CityRideC2bBody,
): Promise<void> {
  const received = Number(body.TransAmount);
  const validAmount = Number.isSafeInteger(received) && received > 0;
  const amountMinor = validAmount ? received * 100 : 0;
  const receipt = transId;
  const payment = await db.$transaction(async (tx) => {
    // Serialize against any other confirmation for the same City Ride.
    await tx.$queryRaw`SELECT "id" FROM "CityRideBooking" WHERE "id" = ${cityRideId} FOR UPDATE`;
    const ride = await tx.cityRideBooking.findUnique({ where: { id: cityRideId } });
    if (!ride) return null;
    const existing = await tx.mpesaTransaction.findUnique({ where: { checkoutRequestId: transId } });
    if (existing) return { duplicate: true as const };
    const enough =
      validAmount &&
      amountMinor === ride.totalMinor &&
      ride.status === "awaiting_payment" &&
      ride.paymentStatus === "unpaid";
    await tx.mpesaTransaction.create({
      data: {
        cityRideBookingId: ride.id,
        phone: body.MSISDN || "paybill",
        amount: amountMinor,
        checkoutRequestId: transId,
        merchantRequestId: `c2b-${body.TransTime || Date.now()}`,
        status: enough ? "confirmed" : "failed",
        resultCode: enough ? RESULT_CODES.SUCCESS : "4001",
        resultDesc: enough
          ? "C2B confirmation — paybill payment matched to City Ride booking"
          : !validAmount
            ? "C2B payment has an invalid amount and needs finance review"
            : amountMinor !== ride.totalMinor
              ? `C2B amount mismatch: received KSh ${received}; City Ride requires exactly KSh ${ride.totalMinor / 100}`
              : `C2B payment received but City Ride is ${ride.paymentStatus === "paid" ? ride.status : ride.status.replace("_", " ")}`,
        mpesaReceipt: receipt,
        confirmedAt: enough ? new Date() : null,
      },
    });
    return { duplicate: false as const, ride, enough };
  });
  if (!payment || payment.duplicate) return;
  const { ride, enough } = payment;
  if (enough) {
    await confirmCityRidePayment(ride.id, { receipt, checkoutRequestId: transId });
    await audit({
      actorId: "system",
      actorName: "Daraja C2B",
      actorRole: "system",
      action: "payment.c2b_confirmed",
      entity: "city_ride_booking",
      entityId: ride.id,
      metadata: { code: ride.code, receipt, amountMinor },
    });
  } else {
    await audit({
      actorId: "system",
      actorName: "Daraja C2B",
      actorRole: "system",
      action: "payment.c2b_mismatch",
      entity: "city_ride_booking",
      entityId: ride.id,
      metadata: {
        code: ride.code,
        receipt,
        amountMinor: validAmount ? amountMinor : null,
        bookingStatus: ride.status,
        paymentStatus: ride.paymentStatus,
      },
    });
  }
}

/**
 * Safaricom Daraja → C2B confirmation webhook.
 *
 * This is what fires when a passenger pays the platform Pay Bill manually
 * (the "Pay bill" option in the Pay Sheet). BillRefNumber carries the Mi-Reli
 * booking code (the account number the passenger typed). Only an exact-amount
 * payment confirms a booking; underpayments, overpayments, and payments for
 * closed bookings stay visible for finance review.
 */
export async function POST(req: NextRequest) {
  const accepted = NextResponse.json({ ResultCode: 0, ResultDesc: "Accepted" });
  if (!verifyCallbackToken("c2b", req.nextUrl.searchParams.get("mireli_token"))) {
    return NextResponse.json({ error: "Invalid callback authorization" }, { status: 401 });
  }
  try {
    const body = (await req.json().catch(() => ({}))) as {
      TransactionType?: string;
      TransID?: string;
      TransTime?: string;
      TransAmount?: string | number;
      BusinessShortCode?: string;
      BillRefNumber?: string;
      MSISDN?: string;
    };
    const transId = body.TransID;
    const billRef = (body.BillRefNumber || "").trim().toUpperCase();
    if (!transId || !billRef) return accepted;

    // Only accept confirmations for the configured shortcode (when one exists)
    const creds = await resolveDaraja();
    if (creds.shortcode && body.BusinessShortCode && String(body.BusinessShortCode) !== creds.shortcode) {
      await audit({
        actorId: "system",
        actorName: "Daraja C2B",
        actorRole: "system",
        action: "payment.c2b_ignored",
        entity: "booking",
        entityId: billRef,
        metadata: { reason: "short code mismatch", got: body.BusinessShortCode },
      });
      return accepted;
    }

    const bookingRef = await db.booking.findUnique({ where: { code: billRef }, select: { id: true } });
    if (!bookingRef) {
      // City Ride bookings use CR-XXXXXXXX account references.
      const cityRideModel = (db as unknown as {
        cityRideBooking?: { findUnique: (args: { where: { code: string }; select: { id: true } }) => Promise<{ id: string } | null> };
      }).cityRideBooking;
      const cityRideRef = billRef.startsWith("CR-") && cityRideModel
        ? await cityRideModel.findUnique({ where: { code: billRef }, select: { id: true } })
        : null;
      if (cityRideRef) {
        await handleCityRideC2b(cityRideRef.id, transId, body);
        return accepted;
      }
      // Unknown account — accept so Daraja stops retrying; flagged for recon.
      await audit({
        actorId: "system",
        actorName: "Daraja C2B",
        actorRole: "system",
        action: "payment.c2b_unknown_account",
        entity: "booking",
        entityId: billRef,
        metadata: { transId, amount: body.TransAmount, msisdn: body.MSISDN },
      });
      return accepted;
    }

    const receivedAmount = Number(body.TransAmount);
    const validAmount = Number.isSafeInteger(receivedAmount) && receivedAmount > 0;
    const amount = validAmount ? receivedAmount : 0;
    const receipt = transId; // C2B confirmations carry the real M-Pesa receipt
    const payment = await db.$transaction(async (tx) => {
      // Serialize Paybill receipts against automatic checkout expiry. A
      // callback arriving after cancellation is retained as a finance exception.
      await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingRef.id} FOR UPDATE`;
      const booking = await tx.booking.findUnique({
        where: { id: bookingRef.id },
        include: { ledgerEntry: true },
      });
      if (!booking) return null;

      const existing = await tx.mpesaTransaction.findUnique({ where: { checkoutRequestId: transId } });
      if (existing) return { duplicate: true as const };

      const enough = validAmount && amount === booking.cashDue && booking.status === "awaiting_payment" && !booking.ledgerEntry;
      await tx.mpesaTransaction.create({
        data: {
          bookingId: booking.id,
          phone: body.MSISDN || "paybill",
          amount,
          checkoutRequestId: transId,
          merchantRequestId: `c2b-${body.TransTime || Date.now()}`,
          status: enough ? "confirmed" : "failed",
          resultCode: enough ? RESULT_CODES.SUCCESS : "4001",
          resultDesc: enough
            ? "C2B confirmation — paybill payment matched to booking"
            : !validAmount
              ? "C2B payment has an invalid amount and needs finance review"
              : amount !== booking.cashDue
                ? `C2B amount mismatch: received KSh ${amount}; booking requires exactly KSh ${booking.cashDue}`
                : `C2B payment received but booking is ${booking.status}`,
          mpesaReceipt: receipt,
          confirmedAt: enough ? new Date() : null,
        },
      });
      return { duplicate: false as const, booking, enough };
    });
    if (!payment || payment.duplicate) return accepted;
    const { booking, enough } = payment;

    if (enough) {
      await confirmBookingPayment(booking.id, {
        receipt: receipt || generateMpesaReceipt(),
        checkoutRequestId: transId,
      });
      await audit({
        actorId: "system",
        actorName: "Daraja C2B",
        actorRole: "system",
        action: "payment.c2b_confirmed",
        entity: "booking",
        entityId: booking.id,
        metadata: { code: booking.code, receipt, amount },
      });
    } else {
      await audit({
        actorId: "system",
        actorName: "Daraja C2B",
        actorRole: "system",
        action: "payment.c2b_mismatch",
        entity: "booking",
        entityId: booking.id,
        metadata: { code: booking.code, receipt, amount: validAmount ? amount : null, bookingStatus: booking.status },
      });
    }
  } catch {
    // Never 500.
  }
  return accepted;
}
