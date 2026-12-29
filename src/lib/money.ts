import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import * as daraja from "@/lib/daraja";
import type {Prisma} from "@prisma/client";
import {calculateSettlement} from "@/lib/payout-settlement";
import {DriverError} from "@/lib/driver/errors";
import { attemptBookingTicketEmail } from "@/lib/booking-ticket-email";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import { submitRefund } from "@/lib/refund-settlement";
import { ACTIVE_BOOKING_STATUSES, BOOKING_MACHINE, casUpdateMany } from "@/lib/state-machines";
import { computeAllocation, resolveCommissionPolicy } from "@/lib/finance/commission";
import { kesToMinor } from "@/lib/finance/money";
import { creditTripEarnings, postCollection } from "@/lib/finance/wallet";
import { confirmCityRidePayment } from "@/lib/city-rides/payment";
import {
  calculateLateCancellationCredit,
  describeCancellationCutoff,
  getPassengerCancellationTier,
  LATE_CANCELLATION_CREDIT_VALIDITY_DAYS,
} from "@/lib/cancellation-policy";

/**
 * The money engine.
 *
 * Principle: money is collected into the platform's own M-Pesa shortcode first
 * — it never goes directly to a driver. Every shilling is tracked in the
 * ledger as exactly one of:
 *   held | driver_payable | commission_taken | refunded | partially_refunded
 *   | converted_to_credit | partially_converted_to_credit | forfeited
 *
 * The admin never touches these flows — they are config-driven and automatic.
 */

// ─── Config ──────────────────────────────────────────────────────────────────

export const NTSA_COMMISSION_CAP = 0.18;

export async function getConfig() {
  const cfg = await db.platformConfig.findUnique({ where: { id: "main" } });
  if (!cfg) throw new DriverError(503,"PLATFORM_NOT_CONFIGURED","Booking and settlement settings require operations setup.");
  return cfg;
}

// ─── Credits (travel vouchers — never cashed out) ────────────────────────────

export async function issueCredit(params: {
  passengerId: string;
  sourceBookingId?: string;
  amount: number;
  note?: string;
  validityDays: number;
}) {
  return db.credit.create({
    data: {
      passengerId: params.passengerId,
      sourceBookingId: params.sourceBookingId,
      amount: params.amount,
      initialAmount: params.amount,
      note: params.note,
      expiresAt: new Date(Date.now() + params.validityDays * 24 * 60 * 60 * 1000),
    },
  });
}

/** FIFO partial redemption across a passenger's active credits.
 *  Returns total applied; each credit is reduced (marked "redeemed" only once
 *  fully used). A credit is never cashed out — it only ever offsets fares. */
export async function applyCredits(
  passengerId: string,
  bookingId: string,
  needed: number,
  options: { requireFull?: boolean } = {},
): Promise<number> {
  return db.$transaction(async (tx) => {
    // A balance read followed by independent updates can double-spend when a
    // passenger checks out in two tabs. Lock every existing active credit for
    // this passenger first; concurrent redemptions then re-read the balance
    // only after the previous transaction commits.
    await tx.$queryRaw`
      SELECT "id" FROM "Credit"
      WHERE "passengerId" = ${passengerId}
        AND "status" = 'active'
        AND "amount" > 0
      ORDER BY "expiresAt" ASC, "id" ASC
      FOR UPDATE
    `;
    const now = new Date();
    const credits = await tx.credit.findMany({
      where: {
        passengerId,
        status: "active",
        amount: { gt: 0 },
        expiresAt: { gt: now },
      },
      orderBy: [{ expiresAt: "asc" }, { id: "asc" }], // FIFO, stable tie-break
    });
    const available = credits.reduce((sum, credit) => sum + credit.amount, 0);
    if (options.requireFull && available < needed) return 0;

    let applied = 0;
    for (const credit of credits) {
      if (applied >= needed) break;
      const take = Math.min(credit.amount, needed - applied);
      if (take <= 0) continue;
      const remaining = credit.amount - take;
      await tx.credit.update({
        where: { id: credit.id },
        data: {
          amount: remaining,
          status: remaining <= 0 ? "redeemed" : "active",
          redeemedAt: remaining <= 0 ? now : null,
          redeemedBookingId: bookingId,
        },
      });
      applied += take;
    }
    return applied;
  });
}

/** Restore a credit portion when a booking that used credit is cancelled
 *  early or by the platform (the passenger gave notice / wasn't at fault). */
export async function restoreCredit(params: {
  passengerId: string;
  sourceBookingId: string;
  amount: number;
  validityDays: number;
  note: string;
}) {
  if (params.amount <= 0) return null;
  return issueCredit({
    passengerId: params.passengerId,
    sourceBookingId: params.sourceBookingId,
    amount: params.amount,
    note: params.note,
    validityDays: params.validityDays,
  });
}

export async function expireStaleCredits(): Promise<number> {
  const res = await db.credit.updateMany({
    where: { status: "active", expiresAt: { lte: new Date() } },
    data: { status: "expired" },
  });
  return res.count;
}

// ─── Fare collection → ledger ────────────────────────────────────────────────

/** On STK success callback: create the ledger entry with status = held.
 *  This is money sitting in the platform shortcode, not yet belonging to
 *  anyone. Credit-funded value is recorded alongside for full-fare tracking
 *  but only `cashAmount` ever moved through M-Pesa. */
export async function recordCollection(params: {
  bookingId: string;
  totalAmount: number;
  vatAmount?: number;
  vatMinor?: number;
  cashAmount: number;
  creditApplied: number;
  homeSurchargeAmount: number;
  platformFeeAmount: number;
  mpesaReceipt: string | null;
}) {
  const initial = await db.booking.findUnique({
    where: { id: params.bookingId },
    select: { reservationTripId: true, tripId: true },
  });
  return db.$transaction(async (tx) => {
    const lockTripId = initial?.reservationTripId ?? initial?.tripId;
    if (lockTripId) {
      await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${lockTripId} FOR UPDATE`;
    }
    await tx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${params.bookingId} FOR UPDATE`;
    let booking = await tx.booking.findUnique({ where: { id: params.bookingId }, include: { ledgerEntry: true } });
    if (!booking) throw new Error("Cannot record a collection for a missing booking");

    booking = await assignHeldBookingAfterPayment(tx, booking);
    if (booking.ledgerEntry) {
      // The collection journal is idempotent on the ledger entry, so a retried
      // callback can never record the same passenger payment twice.
      await postCollection(tx, {
        id: booking.ledgerEntry.id,
        bookingId: booking.id,
        tripId: booking.ledgerEntry.tripId,
        vatMinor: booking.ledgerEntry.vatMinor || booking.ledgerEntry.vatAmount * 100,
        totalAmount: booking.ledgerEntry.totalAmount,
        cashAmount: booking.ledgerEntry.cashAmount,
        creditApplied: booking.ledgerEntry.creditApplied,
      });
      return booking.ledgerEntry;
    }
    const entry = await tx.ledgerEntry.create({
      data: {
        bookingId: params.bookingId,
        tripId: booking.tripId,
        totalAmount: params.totalAmount,
        vatAmount: params.vatAmount ?? 0,
        vatMinor: params.vatMinor ?? (params.vatAmount ?? 0) * 100,
        cashAmount: params.cashAmount,
        creditApplied: params.creditApplied,
        homeSurchargeAmount: params.homeSurchargeAmount,
        platformFeeAmount: params.platformFeeAmount,
        mpesaReceipt: params.mpesaReceipt,
        collectedAt: params.cashAmount > 0 ? new Date() : null,
        status: "held",
      },
    });
    await postCollection(tx, {
      id: entry.id,
      bookingId: booking.id,
      tripId: entry.tripId,
      vatMinor: entry.vatMinor,
      totalAmount: params.totalAmount,
      cashAmount: params.cashAmount,
      creditApplied: params.creditApplied,
    });
    return entry;
  });
}

/** Commit a private seat hold to the driver's manifest only at payment time. */
async function assignHeldBookingAfterPayment(
  tx: Prisma.TransactionClient,
  booking: Prisma.BookingGetPayload<{ include: { ledgerEntry: true } }>,
) {
  if (!["awaiting_payment", "confirmed"].includes(booking.status)) {
    return booking;
  }
  const heldTripId = booking.tripId ?? booking.reservationTripId;
  if (!heldTripId || (booking.status === "confirmed" && booking.tripId)) return booking;
  const trip = await tx.trip.findUnique({
    where: { id: heldTripId },
    select: {
      id: true,
      status: true,
      departureAt: true,
      driverId: true,
      driver: { select: { status: true } },
    },
  });
  const available = trip &&
    trip.driverId &&
    trip.driver?.status === "active" &&
    ["scheduled", "locked"].includes(trip.status) &&
    trip.departureAt.getTime() > Date.now();
  if (!available) {
    const released = await tx.booking.update({
      where: { id: booking.id },
      data: {
        tripId: null,
        reservationTripId: null,
        allocationNote: "Payment was received, but the reserved departure became unavailable. Support review is required; do not pay again.",
      },
      include: { ledgerEntry: true },
    });
    if (trip) {
      const refreshedTrip = await tx.trip.findUnique({
        where: { id: trip.id },
        select: {
          capacity: true,
          bookings: {
            where: { status: { in: ["awaiting_payment", "confirmed", "boarded"] } },
            select: { seats: true, isCharter: true },
          },
          reservedBookings: {
            where: { status: { in: ["awaiting_payment", "confirmed", "boarded"] } },
            select: { seats: true, isCharter: true },
          },
        },
      });
      if (refreshedTrip) {
        const activeBookings = [...refreshedTrip.bookings, ...refreshedTrip.reservedBookings];
        const bookedSeats = activeBookings.some((active) => active.isCharter)
          ? refreshedTrip.capacity
          : activeBookings.reduce((sum, active) => sum + active.seats, 0);
        await tx.trip.update({ where: { id: trip.id }, data: { bookedSeats } });
      }
    }
    return released;
  }
  return tx.booking.update({
    where: { id: booking.id },
    data: { tripId: trip.id, reservationTripId: null, status: "confirmed" },
    include: { ledgerEntry: true },
  });
}

// ─── Refund tiers ────────────────────────────────────────────────────────────

export type RefundTier =
  | "early" // notice at least 24 hours before scheduled pickup → full cash refund
  | "late" // notice inside 24 hours → 75% credit, valid 30 days; 25% forfeited
  | "no_show" // never cancelled, never showed → forfeited
  | "platform_cancelled"; // platform/driver cancelled → full cash refund always

/** Resolves the passenger tier from the timestamped request and pickup schedule. */
export async function resolveRefundTier(bookingId: string): Promise<{
  tier: RefundTier | null;
  detail: string;
}> {
  const booking = await db.booking.findUnique({
    where: { id: bookingId },
    include: { trip: true, reservationTrip: true, ledgerEntry: true },
  });
  if (!booking) return { tier: null, detail: "Booking not found" };

  if (booking.status === "awaiting_payment" && !booking.ledgerEntry)
    return { tier: null, detail: "Nothing collected yet — booking simply voids." };
  if (["cancelled", "completed", "no_show"].includes(booking.status))
    return { tier: null, detail: `Booking already ${booking.status}.` };

  const trip = booking.trip ?? booking.reservationTrip;
  if (!trip)
    return booking.ledgerEntry
      ? { tier: "platform_cancelled", detail: "Payment was collected but no trip assignment was completed — a full refund is due." }
      : { tier: null, detail: "Booking not yet allocated to a trip — voids without refund." };

  if (trip.status === "cancelled")
    return { tier: "platform_cancelled", detail: "Trip was cancelled by the platform." };
  if (trip.status === "departed" || trip.status === "completed")
    return { tier: null, detail: "Trip already departed — cancellation window closed." };

  const cfg = await getConfig();
  const requestedAt = booking.cancellationRequestedAt ?? new Date();
  const tier = getPassengerCancellationTier(requestedAt, trip.departureAt, cfg.fullRefundCutoffMinutes);
  const cutoff = describeCancellationCutoff(cfg.fullRefundCutoffMinutes);
  return tier === "early"
    ? { tier, detail: `Request received at least ${cutoff} before scheduled pickup — full refund.` }
    : { tier, detail: `Request received within ${cutoff} of scheduled pickup — 75% travel credit for 30 days; 25% is forfeited.` };
}

const REFUND_METHOD_WINDOW_MS = 24 * 60 * 60 * 1000; // Reversal works in a short window

/** Executes the cancellation outcome for a collected booking. */
export async function executeCancellation(params: {
  bookingId: string;
  actor: { id: string; name: string; role: "passenger" | "admin" | "system" };
  trigger:
    | "passenger_cancel"
    | "platform_cancel"
    | "trip_cancel_unboarded"
    | "admin_override"
    | "no_show_resolution";
  overrideAmount?: number; // admin_override partial refund
}): Promise<{ outcome: string; tier: RefundTier | null }> {
  const cfg = await getConfig();
  const booking = await db.booking.findUnique({
    where: { id: params.bookingId },
    include: { trip: true, ledgerEntry: true },
  });
  if (!booking) throw new Error("Booking not found");
  const entry = booking.ledgerEntry;

  // Nothing collected yet → just void the booking (CAS: only if still active)
  if (!entry) {
    const voided = await casUpdateMany(
      "booking",
      { id: booking.id },
      BOOKING_MACHINE,
      ACTIVE_BOOKING_STATUSES,
      "cancelled",
      { cancelledAt: new Date(), cancelTier: "early" },
    );
    if (voided === 0) throw new DriverError(409, "BOOKING_NOT_ACTIVE", "Booking already moved on — refresh and retry.");
    await audit({
      actorId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: "booking.void_unpaid",
      entity: "booking",
      entityId: booking.id,
      metadata: { code: booking.code },
    });
    return { outcome: "voided_unpaid", tier: "early" };
  }

  let tier: RefundTier;
  if (params.trigger === "no_show_resolution") {
    tier = "no_show";
  } else if (params.trigger === "platform_cancel" || params.trigger === "trip_cancel_unboarded") {
    tier = "platform_cancelled";
  } else if (params.trigger === "admin_override") {
    tier = "late"; // override treated as a discretionary cash refund post-lock
  } else {
    const resolved = await resolveRefundTier(booking.id);
    if (!resolved.tier) throw new Error(resolved.detail);
    tier = resolved.tier;
  }

  const now = new Date();

  if (tier === "early" || tier === "platform_cancelled") {
    // Full cash refund — Reversal if inside the short window, else B2C
    const method =
      entry.collectedAt && now.getTime() - entry.collectedAt.getTime() < REFUND_METHOD_WINDOW_MS
        ? "reversal"
        : "b2c";
    const refund = await db.refundRecord.create({
      data: {
        ledgerEntryId: entry.id,
        bookingId: booking.id,
        amount: entry.cashAmount,
        creditRestored: entry.creditApplied,
        reason:
          tier === "platform_cancelled"
            ? "platform_cancelled"
            : "cancelled_early",
        method,
        status: "pending",
      },
    });

    let refundStatus: "completed" | "pending" | "failed" = "completed";
    if (entry.cashAmount > 0) {
      refundStatus = await submitRefund(refund.id);
    } else {
      // Credit-only booking: no cash to move, ledger simply releases the hold
      await db.refundRecord.update({
        where: { id: refund.id },
        data: { status: "completed", mpesaResultCode: daraja.RESULT_CODES.SUCCESS, completedAt: new Date() },
      });
      await db.ledgerEntry.update({
        where: { id: entry.id },
        data: { status: "refunded", statusChangedAt: new Date() },
      });
    }

    // Restore the credit portion (passenger gave notice / not at fault)
    await restoreCredit({
      passengerId: booking.passengerId,
      sourceBookingId: booking.id,
      amount: entry.creditApplied,
      validityDays: cfg.creditValidityDays,
      note: `Credit restored — refund on ${booking.code}`,
    });

    const cancelled = await casUpdateMany(
      "booking",
      { id: booking.id },
      BOOKING_MACHINE,
      ACTIVE_BOOKING_STATUSES,
      "cancelled",
      { cancelledAt: now, cancelTier: tier },
    );
    if (cancelled === 0) throw new DriverError(409, "BOOKING_NOT_ACTIVE", "Booking already moved on — refund flow aborted.");
    await audit({
      actorId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: tier === "platform_cancelled" ? "money.platform_refund" : "money.refund_early",
      entity: "booking",
      entityId: booking.id,
      metadata: { code: booking.code, amount: entry.cashAmount, method, tier },
    });
    return { outcome: refundStatus === "completed" ? "refunded" : refundStatus === "pending" ? "refund_pending" : "refund_failed", tier };
  }

  if (tier === "late") {
    if (params.trigger === "admin_override") {
      // Discretionary cash refund by admin (disputes) — amount from params
      const priorRefunds = await db.refundRecord.aggregate({
        where: { ledgerEntryId: entry.id, status: { in: ["pending", "completed"] } },
        _sum: { amount: true },
      });
      const remainingCash = Math.max(0, entry.cashAmount - (priorRefunds._sum.amount || 0));
      const amount = Math.min(params.overrideAmount ?? remainingCash, remainingCash);
      if (amount <= 0) throw new DriverError(409, "REFUND_BALANCE_EXHAUSTED", "No unrefunded cash remains on this booking.");
      // Commission reversal is proportional — the platform never keeps a
      // commission on a refunded fare.
      const cfgC = await getConfig();
      const refundedShare = entry.totalAmount > 0 ? Math.min(1, amount / entry.totalAmount) : 0;
      const split = calculateSettlement(
        entry.totalAmount,
        entry.homeSurchargeAmount,
        entry.platformFeeAmount,
        Math.round(cfgC.commissionRate * 10000),
        false,
        entry.vatAmount,
      );
      const platformRetained = split.commission + split.platformFee;
      const commissionReversed = booking.isCharter
        ? Math.round(platformRetained * refundedShare)
        : 0;
      const driverClawback = amount - commissionReversed;
      const refund = await db.refundRecord.create({
        data: {
          ledgerEntryId: entry.id,
          bookingId: booking.id,
          amount,
          reason: "admin_override",
          method: "b2c",
          status: "pending",
          commissionReversed,
          driverClawback,
        },
      });
      const refundStatus = await submitRefund(refund.id);
      const cancelledAdmin = await casUpdateMany(
        "booking",
        { id: booking.id },
        BOOKING_MACHINE,
        ACTIVE_BOOKING_STATUSES,
        "cancelled",
        { cancelledAt: now, cancelTier: "late" },
      );
      if (cancelledAdmin === 0) throw new DriverError(409, "BOOKING_NOT_ACTIVE", "Booking already moved on — admin refund flow aborted.");
      await audit({
        actorId: params.actor.id,
        actorName: params.actor.name,
        actorRole: params.actor.role,
        action: "money.admin_override_refund",
        entity: "booking",
        entityId: booking.id,
        metadata: { code: booking.code, amount, commissionReversed, driverClawback },
      });
      return { outcome: refundStatus === "completed" ? "admin_refund" : refundStatus === "pending" ? "refund_pending" : "refund_failed", tier: "late" };
    }

    // Passenger late cancellation: issue 75% of the paid fare as travel
    // credit for 30 days and explicitly record the remaining 25% as forfeited.
    const creditAmount = calculateLateCancellationCredit(entry.totalAmount);
    const forfeitedAmount = entry.totalAmount - creditAmount;
    if (creditAmount > 0) {
      await issueCredit({
        passengerId: booking.passengerId,
        sourceBookingId: booking.id,
        amount: creditAmount,
        note: `Late cancellation of ${booking.code} — 75% travel credit`,
        validityDays: LATE_CANCELLATION_CREDIT_VALIDITY_DAYS,
      });
    }
    await db.ledgerEntry.update({
      where: { id: entry.id },
      data: {
        status: creditAmount > 0 ? "partially_converted_to_credit" : "forfeited",
        statusChangedAt: new Date(),
      },
    });
    const cancelledLate = await casUpdateMany(
      "booking",
      { id: booking.id },
      BOOKING_MACHINE,
      ACTIVE_BOOKING_STATUSES,
      "cancelled",
      { cancelledAt: now, cancelTier: "late" },
    );
    if (cancelledLate === 0) throw new DriverError(409, "BOOKING_NOT_ACTIVE", "Booking already moved on — late-cancel flow aborted.");
    await audit({
      actorId: params.actor.id,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      action: "money.late_cancel_to_credit",
      entity: "booking",
      entityId: booking.id,
      metadata: {
        code: booking.code,
        creditIssued: creditAmount,
        forfeitedAmount,
        validDays: LATE_CANCELLATION_CREDIT_VALIDITY_DAYS,
      },
    });
    return { outcome: "partially_converted_to_credit", tier: "late" };
  }

  // no_show — reached only via the completion engine
  await db.booking.update({
    where: { id: booking.id },
    data: { status: "no_show", cancelTier: "no_show" },
  });
  await db.ledgerEntry.update({
    where: { id: entry.id },
    data: { status: "forfeited", statusChangedAt: new Date() },
  });
  await audit({
    actorId: params.actor.id,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    action: "money.no_show_forfeit",
    entity: "booking",
    entityId: booking.id,
    metadata: { code: booking.code, amount: entry.totalAmount },
  });
  return { outcome: "forfeited", tier: "no_show" };
}

// ─── Trip completion → payout records ────────────────────────────────────────

/** Fires when a trip is COMPLETED (service delivered) — never at booking,
 *  never at lock. Creates one payout record per booking manifest line. */
export async function onTripCompleted(tripId: string) {
  const cfg=await getConfig();
  const payoutIds=await db.$transaction(tx=>settleCompletedTrip(tx,tripId,cfg.commissionRate));
  if(cfg.payoutMode==="instant_per_trip")for(const id of payoutIds)await executePayout(id);
}

/**
 * Settle a completed trip inside the driver's command transaction, so the
 * receipt and the money state commit together.
 *
 * In wallet mode each boarded booking produces an immutable earnings
 * allocation and one balanced journal that splits the fare into commission,
 * platform fee and the driver's now-withdrawable balance. The legacy
 * per-trip payout record path remains for migration only.
 */
export async function settleCompletedTrip(tx:Prisma.TransactionClient,tripId:string,commissionRate:number) {
  // The resolved commission policy is authoritative; the legacy argument stays
  // so existing callers keep compiling.
  void commissionRate;
  const trip=await tx.trip.findUnique({where:{id:tripId},include:{bookings:{include:{ledgerEntry:true}}}});
  if(!trip || trip.status!=="departed" || !trip.driverId)return [];
  if(trip.bookings.some(b=>b.status==="confirmed"))throw new Error("Resolve every passenger boarding outcome before completion.");
  const claimed=await tx.trip.updateMany({where:{id:tripId,status:"departed"},data:{status:"completed",completedAt:new Date()}});
  if(claimed.count!==1)return [];
  const cfg=await tx.platformConfig.findUnique({where:{id:"main"}});
  const walletMode=cfg?.driverWalletEnabled ?? true;
  const now=new Date();
  const legacyPayoutIds:string[]=[];
  for(const booking of trip.bookings) {
    const entry=booking.ledgerEntry;
    if(booking.status!=="boarded" || !entry || entry.status!=="held")continue;
    const policy=await resolveCommissionPolicy(tx,{driverId:trip.driverId,category:booking.isCharter?"charter":"shared",at:now});
    const vatMinor=entry.vatMinor || entry.vatAmount * 100;
    // Every charter carries an explicit Mireli fee line — KSh 50 per seat at a
    // stage, 7% of the base at a desired location — so no commission is layered
    // on top. Shared hails with a road-distance surcharge stay fee-only too.
    const commissionExempt=booking.isCharter || entry.homeSurchargeAmount > 0;
    const allocation=computeAllocation({
      fareMinor:kesToMinor(entry.totalAmount),
      surchargeMinor:kesToMinor(entry.homeSurchargeAmount),
      platformFeeMinor:kesToMinor(entry.platformFeeAmount),
      vatMinor,
      commissionExempt,
      isCharter:false,
      policy,
    });
    // A partially boarded party needs an explicit operations decision about its
    // fare. Preserve the held funds and leave the earning pending for review.
    const needsReview=booking.noShowSeats>0;
    await tx.earningsAllocation.create({data:{
      tripId,bookingId:booking.id,driverId:trip.driverId,
      fareMinor:kesToMinor(entry.totalAmount),surchargeMinor:kesToMinor(entry.homeSurchargeAmount),
      platformFeeMinor:allocation.platformFeeMinor,commissionMinor:allocation.commissionMinor,
      vatMinor,netMinor:allocation.netMinor,commissionPolicyId:policy.id,commissionRateBps:commissionExempt?0:policy.rateBps,
      policySnapshot:policy.snapshot,status:needsReview?"pending":"available",releasedAt:needsReview?null:now,
    }});
    if(walletMode) {
      if(!needsReview)await creditTripEarnings(tx,{tripId,bookingId:booking.id,driverId:trip.driverId,
        fareMinor:kesToMinor(entry.totalAmount),surchargeMinor:kesToMinor(entry.homeSurchargeAmount),
        platformFeeMinor:allocation.platformFeeMinor,commissionMinor:allocation.commissionMinor,vatMinor,netMinor:allocation.netMinor});
    } else {
      const payout=await tx.payoutRecord.create({data:{driverId:trip.driverId,tripId,ledgerEntryId:entry.id,
        grossFareTotal:entry.totalAmount,commissionAmount:Math.round(allocation.commissionMinor/100),
        homeSurchargeAmount:entry.homeSurchargeAmount,platformFeeAmount:Math.round(allocation.platformFeeMinor/100),
        netPayoutAmount:Math.round(allocation.netMinor/100),status:needsReview?"needs_review":"queued",
        failureReason:needsReview?"Partial party no-show: settlement requires operations review.":null}});
      if(!needsReview)legacyPayoutIds.push(payout.id);
    }
    if(!needsReview)await tx.ledgerEntry.update({where:{id:entry.id},data:{status:"driver_payable",statusChangedAt:now}});
    await tx.booking.update({where:{id:booking.id},data:{status:"completed"}});
  }
  await tx.auditLog.create({data:{actorId:"system",actorRole:"system",actorName:"Settlement service",action:"trip.completed",entity:"trip",entityId:tripId,metadata:JSON.stringify({walletMode,payoutsCreated:legacyPayoutIds.length})}});
  return legacyPayoutIds;
}

/** Executes one queued payout via B2C. Failure flags for admin review —
 *  never silently retried against a possibly bad number. */
export async function executePayout(payoutId: string): Promise<boolean> {
  const {sendPayout}=await import("@/lib/payout-settlement");
  return sendPayout(payoutId);
}

/** Queued records are the durable jobs; request completion is only a prompt to drain them. */
export async function dispatchInstantPayouts(driverId:string,tripId:string) {
  const cfg=await getConfig();
  // In wallet mode the driver withdraws their own balance; nothing is pushed.
  if(cfg.driverWalletEnabled || cfg.payoutMode!=="instant_per_trip")return;
  const records=await db.payoutRecord.findMany({where:{driverId,tripId,status:"queued"},take:100});
  for(const record of records)try{await executePayout(record.id);}catch(error){
    await db.payoutRecord.updateMany({where:{id:record.id,status:"queued"},data:{failureReason:error instanceof DriverError?error.message:"Transfer preparation requires operations review."}});
  }
}

/** Uses durable, individually correlated transfer attempts; never treats provider acceptance as payment. */
export async function runPayoutBatch(actor: {id:string;name:string;role:"passenger"|"admin"|"system"}) {
  if((await getConfig()).payoutMode==="driver_self_service")return {drivers:0,completed:0,failed:0,processing:0,ambiguous:0,deferred:0};
  const records=await db.payoutRecord.findMany({where:{status:"queued"},take:100,orderBy:{initiatedAt:"asc"}});
  const drivers=new Set(records.map(p=>p.driverId));
  const counts={drivers:drivers.size,completed:0,failed:0,processing:0,ambiguous:0,deferred:0};
  for(const record of records) {
    try{await executePayout(record.id);}catch(error){
      await db.payoutRecord.updateMany({where:{id:record.id,status:"queued"},data:{failureReason:error instanceof DriverError?error.message:"Transfer preparation requires operations review."}});
    }
    const current=await db.payoutRecord.findUnique({where:{id:record.id}});
    if(current?.status==="queued")counts.deferred++;
    if(current && current.status in counts && current.status!=="drivers") counts[current.status as "completed"|"failed"|"processing"|"ambiguous"]++;
  }
  if(counts.deferred===0)await db.platformConfig.update({where:{id:"main"},data:{lastPayoutRunAt:new Date()}});
  await audit({actorId:actor.id,actorName:actor.name,actorRole:actor.role,action:"money.payout_batch_run",entity:"system",entityId:"batch",metadata:counts});
  return counts;
}

/** Is recovery work needed for after-trip payouts? Legacy batch modes remain migration-only. */
export async function isPayoutBatchDue(): Promise<{ due: boolean; mode: string; note: string }> {
  const cfg = await getConfig();
  if (cfg.payoutMode === "driver_self_service")
    return { due:false,mode:cfg.payoutMode,note:"Drivers withdraw eligible earnings from the Driver app." };
  if (cfg.payoutMode === "instant_per_trip")
    return { due:await db.payoutRecord.count({where:{status:"queued"}})>0, mode:cfg.payoutMode,note:"Completion prompts transfer dispatch; sweeps recover queued records. Provider confirmation is still required." };
  const now = new Date();
  if (cfg.payoutMode === "daily") {
    const last = cfg.lastPayoutRunAt;
    const due = !last || now.getTime() - last.getTime() >= 20 * 60 * 60 * 1000;
    return { due, mode: "daily", note: due ? "Daily batch due." : "Already run today." };
  }
  // weekly
  const due = now.getUTCDay() === cfg.payoutDay;
  const last = cfg.lastPayoutRunAt;
  const alreadyThisWeek =
    last && now.getTime() - last.getTime() < 6 * 24 * 60 * 60 * 1000;
  return {
    due: due && !alreadyThisWeek,
    mode: "weekly",
    note: due
      ? alreadyThisWeek
        ? "Batch day — already ran this week."
        : "Payout batch due."
      : `Runs on day ${cfg.payoutDay} of the week.`,
  };
}

// ─── Reconciliation sweep (the nightly job) ──────────────────────────────────

/** Never rely on the callback alone. This sweep resolves any booking left in
 *  an ambiguous state so a missed webhook never silently loses a passenger's
 *  paid seat or a driver's payout trigger. */
export async function runReconciliationSweep(
  actor: { id: string; name: string; role: "passenger" | "admin" | "system" }
) {
  const cfg = await getConfig();
  const now = new Date();
  const summary = {
    recoveredPayments: 0,
    failedPayments: 0,
    completedRefunds: 0,
    flaggedStuckRefunds: 0,
    flaggedWithdrawals: 0,
    expiredCredits: 0,
  };

  // A webhook/verify request can mark the provider transaction confirmed and
  // then fail before creating its ledger entry. Recover those captures from
  // the stored receipt; never query or re-charge the provider for a terminal
  // success. The relation filter keeps normal completed payments out of every
  // nightly run.
  const confirmedWithoutLedger = await db.mpesaTransaction.findMany({
    where: {
      status: "confirmed",
      booking: { is: { ledgerEntry: null } },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  for (const tx of confirmedWithoutLedger) {
    const applied = tx.bookingId
      ? await confirmBookingPayment(tx.bookingId, { receipt: tx.mpesaReceipt || tx.checkoutRequestId, checkoutRequestId: tx.checkoutRequestId })
      : tx.airportTransferId
        ? await confirmAirportTransferPayment(tx.airportTransferId, { receipt: tx.mpesaReceipt || tx.checkoutRequestId, checkoutRequestId: tx.checkoutRequestId })
        : false;
    if (applied) summary.recoveredPayments++;
  }
  const confirmedAirportWithoutLedger = await db.mpesaTransaction.findMany({
    where: { status: "confirmed", bookingId: null, airportTransfer: { is: { ledgerEntry: null } } },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  for (const tx of confirmedAirportWithoutLedger) {
    if (tx.airportTransferId && await confirmAirportTransferPayment(tx.airportTransferId, {
      receipt: tx.mpesaReceipt || tx.checkoutRequestId, checkoutRequestId: tx.checkoutRequestId,
    })) summary.recoveredPayments++;
  }
  // A confirmed City Ride payment may also have arrived before its collection
  // journal was written (for example, a crash between callback and transaction).
  const confirmedCityRides = await db.mpesaTransaction.findMany({
    where: {
      status: "confirmed",
      cityRideBookingId: { not: null },
      cityRideBooking: { is: { paymentStatus: "unpaid" } },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  for (const tx of confirmedCityRides) {
    if (tx.cityRideBookingId && await confirmCityRidePayment(tx.cityRideBookingId, {
      receipt: tx.mpesaReceipt || tx.checkoutRequestId,
      checkoutRequestId: tx.checkoutRequestId,
    })) summary.recoveredPayments++;
  }

  // 1. Ambiguous STK pushes older than the sweep threshold
  const cutoff = new Date(now.getTime() - cfg.sweepPendingMinutes * 60 * 1000);
  const ambiguous = await db.mpesaTransaction.findMany({
    where: { status: { in: ["stk_push_sent", "pending", "ambiguous"] }, createdAt: { lte: cutoff } },
  });
  for (const tx of ambiguous) {
    const statusResult = await daraja.transactionStatus(tx.checkoutRequestId);
    if (statusResult.pending) {
      // Live mode: Daraja has no terminal result yet — leave it for the next sweep.
      continue;
    }
    const ok = statusResult.resultCode === daraja.RESULT_CODES.SUCCESS;
    if (ok && statusResult.mpesaReceipt) {
      await db.mpesaTransaction.update({
        where: { id: tx.id },
        data: {
          status: "confirmed",
          resultCode: statusResult.resultCode,
          resultDesc: statusResult.resultDesc,
          mpesaReceipt: statusResult.mpesaReceipt,
          confirmedAt: now,
        },
      });
      const applied = tx.bookingId
        ? await confirmBookingPayment(tx.bookingId, { receipt: statusResult.mpesaReceipt, checkoutRequestId: tx.checkoutRequestId })
        : tx.airportTransferId
          ? await confirmAirportTransferPayment(tx.airportTransferId, { receipt: statusResult.mpesaReceipt, checkoutRequestId: tx.checkoutRequestId })
          : tx.cityRideBookingId
            ? await confirmCityRidePayment(tx.cityRideBookingId, { receipt: statusResult.mpesaReceipt, checkoutRequestId: tx.checkoutRequestId })
            : false;
      if (applied) summary.recoveredPayments++;
    } else {
      await db.mpesaTransaction.update({
        where: { id: tx.id },
        data: { status: "failed", resultCode: daraja.RESULT_CODES.CANCELLED, resultDesc: "No confirmation — treated as cancelled" },
      });
      summary.failedPayments++;
    }
  }

  // 2. Refunds stuck in pending — flag them for a human to reconcile
  const pendingRefunds = await db.refundRecord.findMany({ where: { status: "pending" } });
  for (const r of pendingRefunds) {
    const stuck = now.getTime() - r.initiatedAt.getTime() > cfg.stuckRefundHours * 60 * 60 * 1000;
    if (stuck) {
      await db.refundRecord.update({
        where: { id: r.id },
        data: { stuckFlaggedAt: now },
      });
      summary.flaggedStuckRefunds++;
    }
  }
  // Local demo only: simulate the provider's asynchronous refund callback.
  // In strict mode, only a correlated Daraja result may complete a refund.
  if (isLocalDemoEnabled()) {
    const completable = await db.refundRecord.findMany({
      where: { status: "pending", stuckFlaggedAt: null },
      take: 20,
    });
    for (const r of completable) {
      await db.refundRecord.update({
        where: { id: r.id },
        data: { status: "completed", mpesaResultCode: daraja.RESULT_CODES.SUCCESS, completedAt: now },
      });
      await db.ledgerEntry.update({
        where: { id: r.ledgerEntryId },
        data: { status: "refunded", statusChangedAt: now },
      });
      summary.completedRefunds++;
    }
  }

  // 3. Provider submissions that never resolved inside the review window are
  //    escalated, not retried: the reservation stays until finance reconciles.
  const staleWithdrawals = await db.withdrawal.findMany({
    where: {
      status: { in: ["submitted", "processing"] },
      submittedAt: { lt: new Date(now.getTime() - cfg.stuckPayoutHours * 60 * 60 * 1000) },
    },
    take: 50,
  });
  for (const withdrawal of staleWithdrawals) {
    const escalated = await db.withdrawal.updateMany({
      where: { id: withdrawal.id, status: withdrawal.status },
      data: {
        status: "review_required",
        failureReason: "No provider result within the review window. Funds stay reserved until reconciliation.",
      },
    });
    if (escalated.count) summary.flaggedWithdrawals++;
  }

  // 4. Expire stale credits
  summary.expiredCredits = await expireStaleCredits();

  await db.platformConfig.update({
    where: { id: "main" },
    data: { lastReconciliationAt: now },
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "money.reconciliation_sweep",
    entity: "system",
    entityId: "sweep",
    metadata: summary,
  });
  return summary;
}

// ─── Payment confirmation (shared by verify step + sweep) ────────────────────

export async function confirmBookingPayment(
  bookingId: string,
  tx: { receipt: string; checkoutRequestId: string }
): Promise<boolean> {
  const initial = await db.booking.findUnique({ where: { id: bookingId }, select: { reservationTripId: true, tripId: true } });
  const confirmed = await db.$transaction(async (dbTx) => {
    // Match the trip-then-booking lock order used by seat allocation and hold
    // expiry. A late capture on a closed booking is recorded but never reopens it.
    const lockTripId = initial?.reservationTripId ?? initial?.tripId;
    if (lockTripId) {
      await dbTx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${lockTripId} FOR UPDATE`;
    }
    await dbTx.$queryRaw`SELECT "id" FROM "Booking" WHERE "id" = ${bookingId} FOR UPDATE`;
    let booking = await dbTx.booking.findUnique({
      where: { id: bookingId },
      include: { ledgerEntry: true },
    });
    if (!booking) return null;

    booking = await assignHeldBookingAfterPayment(dbTx, booking);

    const ledgerEntry = booking.ledgerEntry ?? await dbTx.ledgerEntry.create({
      data: {
        bookingId: booking.id,
        tripId: booking.tripId,
        totalAmount: booking.fareAmount,
        vatAmount: booking.vatAmount,
        vatMinor: booking.vatMinor || booking.vatAmount * 100,
        cashAmount: booking.cashDue,
        creditApplied: booking.creditApplied,
        homeSurchargeAmount: booking.homeSurcharge,
        platformFeeAmount: booking.platformFeeAmount,
        mpesaReceipt: tx.receipt,
        collectedAt: booking.cashDue > 0 ? new Date() : null,
        status: "held",
      },
    });
    await postCollection(dbTx, {
      id: ledgerEntry.id,
      bookingId: booking.id,
      tripId: ledgerEntry.tripId,
      vatMinor: ledgerEntry.vatMinor || ledgerEntry.vatAmount * 100,
      totalAmount: booking.fareAmount,
      cashAmount: booking.cashDue,
      creditApplied: booking.creditApplied,
    });
    return { booking, ledgerEntry };
  });
  if (!confirmed) return false;
  const { booking, ledgerEntry } = confirmed;
  const arrivedAfterClosure = ["cancelled", "no_show"].includes(booking.status);
  const needsAssignmentReview = booking.status === "awaiting_payment";
  await audit({
    actorId: booking.passengerId,
    actorName: "Passenger",
    actorRole: "passenger",
    action: arrivedAfterClosure
      ? "payment.capture_after_closed_booking"
      : needsAssignmentReview ? "payment.confirm_assignment_review" : "payment.confirm",
    entity: "booking",
    entityId: booking.id,
    metadata: {
      receipt: tx.receipt,
      amount: booking.cashDue,
      ledgerEntryId: ledgerEntry.id,
      bookingStatus: booking.status,
      assignmentReviewRequired: needsAssignmentReview,
    },
  });
  // A late capture on a cancelled/no-show booking belongs in the ledger for
  // finance review, but must not confirm the ride or send a stale ticket.
  if (!arrivedAfterClosure && booking.status === "confirmed" && booking.tripId) {
    await attemptBookingTicketEmail(booking.id);
  }
  return true;
}

/** Confirm an airport transfer payment into the same held-fare ledger as SGR. */
export async function confirmAirportTransferPayment(
  transferId: string,
  payment: { receipt: string; checkoutRequestId: string },
): Promise<boolean> {
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AirportTransfer" WHERE "id" = ${transferId} FOR UPDATE`;
    const transfer = await tx.airportTransfer.findUnique({ where: { id: transferId }, include: { ledgerEntry: true } });
    if (!transfer) return null;
    const mpesa = await tx.mpesaTransaction.findUnique({ where: { checkoutRequestId: payment.checkoutRequestId } });
    if (!mpesa || mpesa.airportTransferId !== transfer.id || mpesa.amount !== transfer.fareAmount || mpesa.status !== "confirmed") {
      throw new DriverError(409, "AIRPORT_PAYMENT_MISMATCH", "The confirmed payment does not match this airport transfer.");
    }
    const entry = transfer.ledgerEntry ?? await tx.ledgerEntry.create({
      data: {
        airportTransferId: transfer.id,
        totalAmount: transfer.fareAmount,
        vatAmount: Math.round(transfer.vatMinor / 100),
        vatMinor: transfer.vatMinor,
        cashAmount: transfer.fareAmount,
        creditApplied: 0,
        homeSurchargeAmount: 0,
        platformFeeAmount: transfer.serviceFeeAmount,
        mpesaReceipt: payment.receipt,
        collectedAt: new Date(),
        status: "held",
      },
    });
    await postCollection(tx, {
      id: entry.id,
      airportTransferId: transfer.id,
      totalAmount: entry.totalAmount,
      cashAmount: entry.cashAmount,
      creditApplied: entry.creditApplied,
    });
    if (transfer.status === "awaiting_payment" && transfer.pickupAt > new Date()) {
      await tx.airportTransfer.update({ where: { id: transfer.id }, data: { status: "requested" } });
    }
    return { transfer, entry };
  });
  if (!result) return false;
  const { transfer, entry } = result;
  const expiredOrCancelled = transfer.status === "cancelled" || transfer.pickupAt <= new Date();
  await audit({
    actorId: transfer.passengerId,
    actorName: "Passenger",
    actorRole: "passenger",
    action: expiredOrCancelled ? "airport_payment.capture_after_closed_transfer" : "airport_payment.confirm",
    entity: "airport_transfer",
    entityId: transfer.id,
    metadata: { receipt: payment.receipt, amount: entry.cashAmount, ledgerEntryId: entry.id, status: transfer.status },
  });
  if (expiredOrCancelled) {
    await executeAirportTransferCancellation(transfer.id, { id: "system", name: "Settlement service", role: "system" }, true);
  }
  return true;
}

/** Settle a completed airport ride: flat service fee and VAT are retained, all
 * remaining fare is credited to the assigned driver's wallet. */
export async function settleAirportTransfer(
  tx: Prisma.TransactionClient,
  transferId: string,
  driverId: string,
): Promise<void> {
  const transfer = await tx.airportTransfer.findUnique({
    where: { id: transferId },
    include: { ledgerEntry: true, earningsAllocation: true },
  });
  if (transfer && !transfer.ledgerEntry && transfer.fareAmount === 0) return; // preserve pre-paid-flow legacy requests
  if (!transfer || transfer.driverId !== driverId || !transfer.ledgerEntry || transfer.ledgerEntry.status !== "held") {
    throw new DriverError(409, "AIRPORT_SETTLEMENT_REQUIRED", "This airport transfer has no eligible held payment to settle.");
  }
  const config = await tx.platformConfig.findUnique({ where: { id: "main" }, select: { driverWalletEnabled: true } });
  if (!config?.driverWalletEnabled) {
    throw new DriverError(503, "AIRPORT_WALLET_UNAVAILABLE", "Driver wallet settlement is unavailable. Contact Mireli support before completing this transfer.");
  }
  const entry = transfer.ledgerEntry;
  const fareMinor = kesToMinor(entry.totalAmount);
  const vatMinor = entry.vatMinor || entry.vatAmount * 100;
  const platformFeeMinor = kesToMinor(transfer.serviceFeeAmount);
  const netMinor = fareMinor - vatMinor - platformFeeMinor;
  if (netMinor < 0 || fareMinor !== vatMinor + platformFeeMinor + netMinor) {
    throw new DriverError(409, "AIRPORT_SETTLEMENT_INVALID", "This transfer's fare does not balance for settlement.");
  }
  const now = new Date();
  await tx.earningsAllocation.create({
    data: {
      airportTransferId: transfer.id,
      driverId,
      fareMinor,
      surchargeMinor: 0,
      platformFeeMinor,
      commissionMinor: 0,
      vatMinor,
      netMinor,
      commissionRateBps: 0,
      policySnapshot: JSON.stringify({ type: "airport_transfer", serviceFeeAmount: transfer.serviceFeeAmount, vatMinor }),
      status: "available",
      releasedAt: now,
    },
  });
  await creditTripEarnings(tx, {
    airportTransferId: transfer.id,
    driverId,
    fareMinor,
    surchargeMinor: 0,
    platformFeeMinor,
    commissionMinor: 0,
    vatMinor,
    netMinor,
  });
  await tx.ledgerEntry.update({ where: { id: entry.id }, data: { status: "driver_payable", statusChangedAt: now } });
  await tx.airportTransfer.update({ where: { id: transfer.id }, data: {
    status: "completed", completedAt: now, driverLat: null, driverLng: null, driverSeenAt: null, etaSeconds: null,
  } });
  await tx.auditLog.create({ data: {
    actorId: driverId,
    actorRole: "driver",
    actorName: "Airport transfer driver",
    action: "airport_transfer.completed",
    entity: "airport_transfer",
    entityId: transfer.id,
    metadata: JSON.stringify({ fareMinor, vatMinor, platformFeeMinor, netMinor }),
  } });
}

/** Apply the SGR refund window to a paid airport transfer. Late passenger
 * cancellations receive the same 75% travel credit; platform cancellations
 * always receive the full cash refund. */
export async function executeAirportTransferCancellation(
  transferId: string,
  actor: { id: string; name: string; role: "passenger" | "admin" | "system" | "driver" },
  platformCancelled = false,
): Promise<{ outcome: string; tier: "early" | "late" | "platform_cancelled" | null }> {
  const config = await getConfig();
  const result = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "AirportTransfer" WHERE "id" = ${transferId} FOR UPDATE`;
    const transfer = await tx.airportTransfer.findUnique({ where: { id: transferId }, include: { ledgerEntry: true } });
    if (!transfer) throw new DriverError(404, "TRANSFER_NOT_FOUND", "Airport transfer not found.");
    if (["completed", "in_progress"].includes(transfer.status) && !platformCancelled) {
      throw new DriverError(409, "TRANSFER_NOT_CANCELLABLE", "This transfer can no longer be cancelled.");
    }
    if (!transfer.ledgerEntry) {
      if (transfer.status !== "cancelled") {
        await tx.airportTransfer.update({ where: { id: transfer.id }, data: { status: "cancelled", cancelledAt: new Date() } });
      }
      return { outcome: "voided_unpaid", tier: null as "early" | "late" | "platform_cancelled" | null, refundId: null };
    }
    const priorRefund = await tx.refundRecord.findFirst({
      where: { airportTransferId: transfer.id, status: { in: ["pending", "completed", "failed"] } },
      orderBy: { initiatedAt: "desc" },
    });
    if (transfer.status === "cancelled" && priorRefund) {
      return { outcome: priorRefund.status === "completed" ? "refunded" : priorRefund.status === "failed" ? "refund_failed" : "refund_pending",
        tier: "platform_cancelled" as const, refundId: null };
    }
    const priorCredit = await tx.credit.findFirst({ where: { sourceAirportTransferId: transfer.id }, select: { id: true } });
    if (transfer.status === "cancelled" && priorCredit) return { outcome: "late_credit_issued", tier: "late" as const, refundId: null };
    const tier: "early" | "late" | "platform_cancelled" = platformCancelled
      ? "platform_cancelled"
      : getPassengerCancellationTier(new Date(), transfer.pickupAt, config.fullRefundCutoffMinutes);
    const now = new Date();
    await tx.airportTransfer.update({ where: { id: transfer.id }, data: {
      status: "cancelled", cancelledAt: now, driverLat: null, driverLng: null, driverSeenAt: null, etaSeconds: null,
    } });
    if (tier === "late") {
      const creditAmount = calculateLateCancellationCredit(transfer.ledgerEntry.totalAmount);
      if (creditAmount > 0) {
        await tx.credit.create({ data: {
          passengerId: transfer.passengerId,
          sourceAirportTransferId: transfer.id,
          amount: creditAmount,
          initialAmount: creditAmount,
          note: `Late cancellation of airport transfer ${transfer.id} — 75% travel credit`,
          expiresAt: new Date(now.getTime() + LATE_CANCELLATION_CREDIT_VALIDITY_DAYS * 24 * 60 * 60 * 1000),
        } });
      }
      await tx.ledgerEntry.update({ where: { id: transfer.ledgerEntry.id }, data: { status: creditAmount > 0 ? "partially_converted_to_credit" : "forfeited", statusChangedAt: now } });
      return { outcome: "late_credit_issued", tier, refundId: null };
    }
    const method = transfer.ledgerEntry.collectedAt && now.getTime() - transfer.ledgerEntry.collectedAt.getTime() < REFUND_METHOD_WINDOW_MS ? "reversal" : "b2c";
    const refund = await tx.refundRecord.create({ data: {
      ledgerEntryId: transfer.ledgerEntry.id,
      airportTransferId: transfer.id,
      amount: transfer.ledgerEntry.cashAmount,
      reason: tier === "platform_cancelled" ? "platform_cancelled" : "cancelled_early",
      method,
      status: "pending",
    } });
    return { outcome: "refund_pending", tier, refundId: refund.id };
  });
  if (result.refundId) {
    const status = await submitRefund(result.refundId);
    await audit({ actorId: actor.id, actorName: actor.name, actorRole: actor.role,
      action: `airport_transfer.${result.tier === "platform_cancelled" ? "platform_refund" : "early_refund"}`,
      entity: "airport_transfer", entityId: transferId, metadata: { outcome: status, tier: result.tier } });
    return { outcome: status === "completed" ? "refunded" : status === "failed" ? "refund_failed" : "refund_pending", tier: result.tier };
  }
  await audit({ actorId: actor.id, actorName: actor.name, actorRole: actor.role, action: `airport_transfer.${result.tier === "late" ? "late_credit" : "cancelled"}`, entity: "airport_transfer", entityId: transferId, metadata: { outcome: result.outcome, tier: result.tier } });
  return { outcome: result.outcome, tier: result.tier };
}
