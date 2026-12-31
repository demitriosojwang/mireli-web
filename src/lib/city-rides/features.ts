/**
 * City Ride post-booking features: cancellation, ratings, masked contact
 * (in-app chat + call requests), live GPS tracking and share-trip links.
 *
 * All access is scoped to the owning passenger or the assigned driver.
 * Nothing here fabricates a phone proxy, a GPS fix, a rating or a refund:
 * refunds stay `refund_pending` until the existing provider settlement engine
 * confirms them, and positions are served only while fresh.
 */
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { postJournal } from "@/lib/finance/ledger";
import { lockCityRideRow, usesRowLocks } from "./row-lock";

export const POSITION_MAX_AGE_MS = 60_000;
const POSITION_MIN_WRITE_INTERVAL_MS = 3_000;

export type CityRideActor = { role: "passenger" | "driver"; id: string };

/** Display-only last-three masking; never a proxy number or a call target. */
export function maskCityRidePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7) return "••••";
  const local = digits.startsWith("254") ? digits.slice(3) : digits.replace(/^0/, "");
  return `+254 ${local.slice(0, 3)}•••${local.slice(-3)}`;
}

async function ownedBooking(bookingId: string, actor: CityRideActor) {
  text(bookingId, "City Ride", 4, 80);
  const booking = await db.cityRideBooking.findUnique({ where: { id: bookingId } });
  if (!booking) throw new DriverError(404, "RIDE_NOT_FOUND", "This City Ride was not found.");
  const owner = actor.role === "passenger"
    ? booking.passengerId === actor.id
    : booking.driverId === actor.id;
  if (!owner) throw new DriverError(403, "RIDE_FORBIDDEN", "This City Ride does not belong to you.");
  return booking;
}

function freshPosition(position: {
  lat: number;
  lng: number;
  accuracyM: number | null;
  bearingDeg: number | null;
  speedMps: number | null;
  recordedAt: Date;
} | null) {
  if (!position) return null;
  if (Date.now() - position.recordedAt.getTime() > POSITION_MAX_AGE_MS) return null;
  return {
    lat: position.lat,
    lng: position.lng,
    accuracyM: position.accuracyM,
    bearingDeg: position.bearingDeg,
    speedMps: position.speedMps,
    recordedAt: position.recordedAt.toISOString(),
  };
}

/** Cancel a City Ride before it starts. Paid cancellations create a real, pending refund. */
export async function cancelCityRide(input: {
  bookingId: string;
  actor: CityRideActor;
  reason?: unknown;
}) {
  const allowed = input.actor.role === "passenger"
    ? ["awaiting_payment", "confirmed", "driver_assigned"]
    : ["driver_assigned"];
  const outcome = await db.$transaction(async (tx) => {
    if (usesRowLocks()) await lockCityRideRow(tx, "CityRideBooking", input.bookingId);
    const booking = await tx.cityRideBooking.findUnique({ where: { id: input.bookingId } });
    if (!booking) throw new DriverError(404, "RIDE_NOT_FOUND", "This City Ride was not found.");
    const owner = input.actor.role === "passenger"
      ? booking.passengerId === input.actor.id
      : booking.driverId === input.actor.id;
    if (!owner) throw new DriverError(403, "RIDE_FORBIDDEN", "This City Ride does not belong to you.");
    if (!allowed.includes(booking.status)) {
      throw new DriverError(409, "RIDE_NOT_CANCELLABLE", "This City Ride has already started or finished.");
    }
    const paid = booking.paymentStatus === "paid";
    const cancelTier = paid ? "full_refund" : "free";
    const now = new Date();
    const claimed = await tx.cityRideBooking.updateMany({
      where: { id: booking.id, status: { in: allowed } },
      data: {
        status: "cancelled",
        cancelTier,
        cancellationRequestedAt: now,
        cancelledAt: now,
        cancelledBy: input.actor.role,
        ...(paid ? { paymentStatus: "refund_pending" } : {}),
      },
    });
    if (claimed.count !== 1) throw new DriverError(409, "RIDE_CHANGED", "This City Ride changed. Refresh and try again.");
    if (paid) {
      // Reverse the held collection in the same ledger and open a pending refund
      // in the existing finance queue. Provider settlement marks it completed.
      await postJournal(tx, {
        sourceKey: `city_ride:refund:${booking.id}`,
        kind: "refund",
        description: `City Ride ${booking.id} cancellation refund`,
        actorId: input.actor.id,
        actorRole: input.actor.role,
        occurredAt: now,
        cityRideBookingId: booking.id,
        postings: [
          { account: "unsettled_fare_liability", direction: "debit", amountMinor: booking.totalMinor },
          { account: "passenger_collections", direction: "credit", amountMinor: booking.totalMinor },
        ],
      });
      const ledger = await tx.ledgerEntry.create({
        data: {
          cityRideBookingId: booking.id,
          totalAmount: Math.round(booking.totalMinor / 100),
          vatAmount: 0,
          cashAmount: Math.round(booking.totalMinor / 100),
          creditApplied: 0,
          homeSurchargeAmount: 0,
          mpesaReceipt: booking.paymentReference,
          collectedAt: booking.paidAt,
          status: "refunded",
        },
      });
      await tx.refundRecord.create({
        data: {
          ledgerEntryId: ledger.id,
          cityRideBookingId: booking.id,
          amount: booking.totalMinor,
          reason: "platform_cancelled",
          method: "b2c",
          status: "pending",
        },
      });
      // Release any GPS fix so a cancelled ride never shows a stale marker.
      await tx.cityRidePosition.deleteMany({ where: { bookingId: booking.id } });
    }
    return { status: "cancelled", cancelTier, refund: paid ? "pending" : "none" };
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.role,
    actorRole: input.actor.role,
    action: `city_ride.${input.actor.role}_cancel`,
    entity: "city_ride_booking",
    entityId: input.bookingId,
    metadata: outcome,
  });
  return { ok: true, bookingId: input.bookingId, ...outcome };
}

/** One star rating per role per completed booking; recomputes the driver's real average. */
export async function submitCityRideRating(input: {
  bookingId: string;
  actor: CityRideActor;
  stars: unknown;
  comment?: unknown;
}) {
  const stars = Number(input.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    throw new DriverError(400, "INVALID_RATING", "Choose between 1 and 5 stars.");
  }
  const comment = input.comment === undefined || input.comment === null || input.comment === ""
    ? null
    : text(input.comment, "Comment", 2, 500);
  const result = await db.$transaction(async (tx) => {
    const booking = await tx.cityRideBooking.findUnique({ where: { id: input.bookingId } });
    if (!booking) throw new DriverError(404, "RIDE_NOT_FOUND", "This City Ride was not found.");
    if (booking.status !== "completed") {
      throw new DriverError(409, "RIDE_NOT_COMPLETED", "You can rate a City Ride only after it is completed.");
    }
    const owner = input.actor.role === "passenger"
      ? booking.passengerId === input.actor.id
      : booking.driverId === input.actor.id;
    if (!owner) throw new DriverError(403, "RIDE_FORBIDDEN", "This City Ride does not belong to you.");
    const created = await tx.cityRideRating.create({
      data: { bookingId: booking.id, authorRole: input.actor.role, stars, comment },
    });
    if (input.actor.role === "passenger" && booking.driverId) {
      const passengerRatings = await tx.cityRideRating.findMany({
        where: { authorRole: "passenger", booking: { driverId: booking.driverId } },
        select: { stars: true },
      });
      const average = passengerRatings.reduce((total, row) => total + row.stars, 0) / passengerRatings.length;
      await tx.driver.update({
        where: { id: booking.driverId },
        data: { rating: Math.round(average * 10) / 10, ratingCount: passengerRatings.length },
      });
    }
    return created;
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.role,
    actorRole: input.actor.role,
    action: "city_ride.rating_submit",
    entity: "city_ride_booking",
    entityId: input.bookingId,
    metadata: { stars },
  });
  return { ok: true, id: result.id, stars: result.stars };
}

async function authorizeMessaging(bookingId: string, actor: CityRideActor) {
  const booking = await ownedBooking(bookingId, actor);
  if (!["confirmed", "driver_assigned", "in_progress", "completed"].includes(booking.status)) {
    throw new DriverError(409, "RIDE_NOT_CONTACTABLE", "Contact is available after payment is confirmed.");
  }
  if (actor.role === "driver" && booking.driverId !== actor.id) {
    throw new DriverError(403, "RIDE_FORBIDDEN", "This City Ride does not belong to you.");
  }
  return booking;
}

export async function cityRideMessages(input: { bookingId: string; actor: CityRideActor }) {
  await authorizeMessaging(input.bookingId, input.actor);
  const rows = await db.cityRideMessage.findMany({
    where: { bookingId: input.bookingId },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  return {
    messages: rows.map((row) => ({
      id: row.id,
      senderRole: row.senderRole,
      body: row.body,
      kind: row.kind,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function sendCityRideMessage(input: {
  bookingId: string;
  actor: CityRideActor;
  body: unknown;
}) {
  const booking = await authorizeMessaging(input.bookingId, input.actor);
  const body = text(input.body, "Message", 1, 500);
  const created = await db.cityRideMessage.create({
    data: {
      bookingId: booking.id,
      senderRole: input.actor.role,
      senderId: input.actor.id,
      body,
      kind: "chat",
    },
  });
  return {
    message: {
      id: created.id,
      senderRole: created.senderRole,
      body: created.body,
      kind: created.kind,
      createdAt: created.createdAt.toISOString(),
    },
  };
}

/** Record a privacy-preserving call request without exposing either party's number. */
export async function requestCityRideCall(input: { bookingId: string; actor: CityRideActor }) {
  const booking = await authorizeMessaging(input.bookingId, input.actor);
  if (booking.status === "completed" || booking.status === "cancelled") {
    throw new DriverError(409, "RIDE_NOT_CONTACTABLE", "This ride is no longer active.");
  }
  const [request] = await db.$transaction([
    db.cityRideCallRequest.create({
      data: { bookingId: booking.id, requesterRole: input.actor.role, status: "pending" },
    }),
    db.cityRideMessage.create({
      data: {
        bookingId: booking.id,
        senderRole: "system",
        senderId: "system",
        kind: "call_request",
        body: `${input.actor.role === "passenger" ? "Passenger" : "Driver"} requested a masked call. Mireli will connect both parties.`,
      },
    }),
  ]);
  const driver = input.actor.role === "passenger" && booking.driverId
    ? await db.driver.findUnique({ where: { id: booking.driverId }, select: { phone: true } })
    : null;
  const targetPhone = input.actor.role === "passenger" ? (driver?.phone ?? "") : booking.passengerPhone;
  return {
    ok: true,
    id: request.id,
    status: request.status,
    maskedPhone: maskCityRidePhone(targetPhone),
  };
}

function positionFields(body: Record<string, unknown>) {
  text(body.idempotencyKey, "Idempotency key", 1, 128);
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180 ||
      (lat === 0 && lng === 0)) {
    throw new DriverError(400, "INVALID_POSITION", "The reported position is invalid.");
  }
  const when = typeof body.recordedAt === "string" ? new Date(body.recordedAt) : new Date(NaN);
  if (Number.isNaN(when.getTime()) || when.getTime() > Date.now() + 5 * 60_000) {
    throw new DriverError(400, "INVALID_POSITION", "The reported time is invalid.");
  }
  const optional = (value: unknown, max: number) => {
    if (value === undefined || value === null) return null;
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0 || num > max) {
      throw new DriverError(400, "INVALID_POSITION", "The reported measurement is invalid.");
    }
    return num;
  };
  return {
    lat,
    lng,
    recordedAt: when,
    accuracyM: optional(body.accuracyM, 1_000),
    bearingDeg: optional(body.bearingDeg, 360),
    speedMps: optional(body.speedMps, 500),
  };
}

/** Accept real GPS fixes from the assigned driver while the ride is active. */
export async function reportCityRidePosition(driverId: string, bookingId: string, body: Record<string, unknown>) {
  text(bookingId, "City Ride", 4, 80);
  const fix = positionFields(body);
  const booking = await db.cityRideBooking.findUnique({
    where: { id: bookingId },
    select: { id: true, driverId: true, status: true },
  });
  if (!booking || booking.driverId !== driverId) {
    throw new DriverError(404, "ASSIGNMENT_NOT_FOUND", "This City Ride is not assigned to your account.");
  }
  if (!["driver_assigned", "in_progress"].includes(booking.status)) {
    throw new DriverError(409, "RIDE_NOT_ACTIVE", "This City Ride is not active.");
  }
  const existing = await db.cityRidePosition.findUnique({
    where: { bookingId },
    select: { recordedAt: true },
  });
  if (existing) {
    const last = existing.recordedAt.getTime();
    if (fix.recordedAt.getTime() <= last || fix.recordedAt.getTime() - last < POSITION_MIN_WRITE_INTERVAL_MS) {
      return { ok: true };
    }
  }
  await db.cityRidePosition.upsert({
    where: { bookingId },
    create: { bookingId, driverId, ...fix },
    update: { driverId, ...fix },
  });
  return { ok: true };
}

export async function cityRideTracking(input: { bookingId: string; actor: CityRideActor }) {
  const booking = await ownedBooking(input.bookingId, input.actor);
  const [driver, position] = await Promise.all([
    booking.driverId
      ? db.driver.findUnique({
          where: { id: booking.driverId },
          select: { name: true, cabType: true, plate: true, rating: true, ratingCount: true },
        })
      : Promise.resolve(null),
    db.cityRidePosition.findUnique({ where: { bookingId: booking.id } }),
  ]);
  return {
    code: booking.code,
    status: booking.status,
    tier: booking.tier,
    pickup: { label: booking.pickupLabel, lat: booking.pickupLat, lng: booking.pickupLng },
    dropoff: { label: booking.dropoffLabel, lat: booking.dropoffLat, lng: booking.dropoffLng },
    driver: driver ? {
      name: driver.name,
      vehicle: driver.cabType,
      plate: driver.plate,
      rating: driver.ratingCount > 0 ? driver.rating : null,
    } : null,
    position: freshPosition(position),
  };
}

/** Public, read-only share view: status and live marker only, never any PII. */
export async function cityRideShareView(token: string) {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(token)) {
    throw new DriverError(404, "SHARE_NOT_FOUND", "This shared trip link is not valid.");
  }
  const booking = await db.cityRideBooking.findUnique({ where: { shareToken: token } });
  if (!booking) throw new DriverError(404, "SHARE_NOT_FOUND", "This shared trip link is not valid.");
  const position = await db.cityRidePosition.findUnique({ where: { bookingId: booking.id } });
  return {
    code: booking.code,
    status: booking.status,
    pickupLabel: booking.pickupLabel,
    dropoffLabel: booking.dropoffLabel,
    position: freshPosition(position),
  };
}

export function newCityRideShareToken(): string {
  return randomBytes(24).toString("hex");
}
