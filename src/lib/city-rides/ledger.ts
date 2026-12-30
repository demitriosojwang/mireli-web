/**
 * City Ride ledger postings.
 *
 * Collections are held as unsettled passenger fares until the ride completes.
 * Completion releases the driver fare to the driver's payable balance and the
 * access fee to Mireli's fee revenue. Every journal is idempotent and balanced;
 * the three booking figures are never recalculated here.
 */
import type { Prisma } from "@prisma/client";
import { DriverError } from "@/lib/driver/errors";
import { postJournal, type JournalRef, type Posting } from "@/lib/finance/ledger";

type Client = Prisma.TransactionClient;

export type CityRideLedgerBooking = {
  id: string;
  driverFareMinor: number;
  accessFeeMinor: number;
  totalMinor: number;
  status: string;
  paymentStatus: string;
};

function assertBookingFigures(booking: CityRideLedgerBooking) {
  for (const value of [booking.driverFareMinor, booking.accessFeeMinor, booking.totalMinor]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new DriverError(409, "INVALID_BOOKING_AMOUNT", "City Ride booking amount is invalid.");
    }
  }
  if (booking.driverFareMinor + booking.accessFeeMinor !== booking.totalMinor) {
    throw new DriverError(409, "UNBALANCED_BOOKING", "City Ride figures do not add up.");
  }
  if (booking.totalMinor <= 0) {
    throw new DriverError(409, "INVALID_BOOKING_AMOUNT", "City Ride total must be positive.");
  }
}

/** Record a confirmed passenger payment into the booking-linked ledger. */
export async function postCityRideCollection(
  tx: Client,
  params: {
    booking: CityRideLedgerBooking;
    paymentReference: string;
    occurredAt?: Date;
    actorId?: string;
  },
): Promise<JournalRef> {
  const { booking } = params;
  assertBookingFigures(booking);
  if (booking.status !== "awaiting_payment" || booking.paymentStatus !== "unpaid") {
    throw new DriverError(409, "BOOKING_NOT_PAYABLE", "This City Ride booking is not awaiting payment.");
  }
  const reference = params.paymentReference.trim();
  if (reference.length < 4 || reference.length > 80) {
    throw new DriverError(400, "PAYMENT_REFERENCE_REQUIRED", "A payment reference is required.");
  }
  const journal = await postJournal(tx, {
    sourceKey: `city_ride:collection:${booking.id}`,
    kind: "collection",
    description: `City Ride ${booking.id} collection`,
    actorId: params.actorId ?? "system",
    actorRole: "system",
    occurredAt: params.occurredAt,
    cityRideBookingId: booking.id,
    postings: [
      { account: "passenger_collections", direction: "debit", amountMinor: booking.totalMinor },
      { account: "unsettled_fare_liability", direction: "credit", amountMinor: booking.totalMinor },
    ],
  });
  const changed = await tx.cityRideBooking.updateMany({
    where: { id: booking.id, status: "awaiting_payment", paymentStatus: "unpaid" },
    data: {
      paymentStatus: "paid",
      status: "confirmed",
      paymentReference: reference,
      paidAt: params.occurredAt ?? new Date(),
    },
  });
  if (changed.count !== 1) {
    throw new DriverError(409, "BOOKING_STATE_CHANGED", "Refresh the City Ride booking before confirming payment.");
  }
  return journal;
}

/** Release a completed ride's driver fare and Mireli access fee. */
export async function postCityRideCompletion(
  tx: Client,
  params: {
    booking: CityRideLedgerBooking;
    driverId: string;
    occurredAt?: Date;
    actorId?: string;
  },
): Promise<JournalRef> {
  const { booking } = params;
  assertBookingFigures(booking);
  if (booking.paymentStatus !== "paid") {
    throw new DriverError(409, "BOOKING_NOT_PAID", "Only a paid City Ride can complete.");
  }
  if (!["confirmed", "driver_assigned", "in_progress"].includes(booking.status)) {
    throw new DriverError(409, "BOOKING_NOT_COMPLETABLE", "This City Ride cannot be completed.");
  }
  const driverId = params.driverId.trim();
  if (!driverId) throw new DriverError(400, "DRIVER_REQUIRED", "A driver is required to complete the ride.");

  const postings: Posting[] = [
    { account: "unsettled_fare_liability", direction: "debit", amountMinor: booking.totalMinor },
  ];
  if (booking.driverFareMinor > 0) {
    postings.push({ account: "driver_available", direction: "credit", amountMinor: booking.driverFareMinor, driverId });
  }
  if (booking.accessFeeMinor > 0) {
    postings.push({ account: "mireli_platform_fees_revenue", direction: "credit", amountMinor: booking.accessFeeMinor });
  }
  const journal = await postJournal(tx, {
    sourceKey: `city_ride:earnings:${booking.id}`,
    kind: "earnings",
    description: `City Ride ${booking.id} completion: driver fare and access fee`,
    actorId: params.actorId ?? "system",
    actorRole: "system",
    occurredAt: params.occurredAt,
    cityRideBookingId: booking.id,
    postings,
  });
  const changed = await tx.cityRideBooking.updateMany({
    where: {
      id: booking.id,
      paymentStatus: "paid",
      status: { in: ["confirmed", "driver_assigned", "in_progress"] },
    },
    data: { status: "completed", driverId, completedAt: params.occurredAt ?? new Date() },
  });
  if (changed.count !== 1) {
    throw new DriverError(409, "BOOKING_STATE_CHANGED", "Refresh the City Ride booking before completing it.");
  }
  // Materialize the driver's wallet row from the same transaction that posted
  // the earnings journal. Only a newly-created journal moves the balance, so a
  // retried or duplicated completion can never credit the driver twice.
  if (!journal.duplicate && booking.driverFareMinor > 0) {
    await tx.driverWallet.upsert({
      where: { driverId },
      create: { driverId, availableMinor: booking.driverFareMinor },
      update: { availableMinor: { increment: booking.driverFareMinor }, version: { increment: 1 } },
    });
  }
  return journal;
}
