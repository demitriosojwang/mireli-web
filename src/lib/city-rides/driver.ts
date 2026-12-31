/**
 * Driver-side City Ride commands: view available/assigned rides, accept a
 * paid ride, start it and complete it. Completion posts the driver-fare and
 * access-fee earnings journal through postCityRideCompletion.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { evaluateDriverApplication } from "@/lib/driver/eligibility";
import { postCityRideCompletion } from "./ledger";
import { lockCityRideRow, usesRowLocks } from "./row-lock";
import { CITY_SERVICES } from "@/lib/ride-service";
import { isDueForDispatch } from "@/lib/reserve/schedule";

type CityRideBookingRow = Prisma.CityRideBookingGetPayload<object>;

function driverBookingDto(booking: CityRideBookingRow, includeContact: boolean) {
  return {
    id: booking.id,
    code: booking.code,
    passengerName: booking.passengerName,
    passengerPhone: includeContact ? booking.passengerPhone : null,
    pickup: { label: booking.pickupLabel, lat: booking.pickupLat, lng: booking.pickupLng },
    dropoff: { label: booking.dropoffLabel, lat: booking.dropoffLat, lng: booking.dropoffLng },
    distanceMeters: booking.distanceMeters,
    ruleVersion: booking.ruleVersion,
    driverFareMinor: booking.driverFareMinor,
    accessFeeMinor: booking.accessFeeMinor,
    totalMinor: booking.totalMinor,
    currency: booking.currency,
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    scheduledFor: booking.scheduledFor?.toISOString() ?? null,
    tier: booking.tier,
    driverId: booking.driverId,
    paymentReference: booking.paymentReference,
    paidAt: booking.paidAt?.toISOString() ?? null,
    completedAt: booking.completedAt?.toISOString() ?? null,
    createdAt: booking.createdAt.toISOString(),
  };
}

const stale = () => new DriverError(409, "CITY_RIDE_CHANGED", "This City Ride changed. Refresh and try again.");

export async function driverCityRideBookings(driverId: string) {
  const driver = await db.driver.findUniqueOrThrow({
    where: { id: driverId },
    include: { application: { include: { documents: { where: { state: { not: "replaced" } } } } } },
  });
  const eligibility = evaluateDriverApplication(driver.application, driver.status);
  const assigned = eligibility.eligible
    ? await db.cityRideBooking.findMany({
        where: { driverId, paymentStatus: "paid", status: { in: ["confirmed", "driver_assigned", "in_progress"] } },
        orderBy: { createdAt: "asc" },
        take: 30,
      })
    : [];
  const cityEnabled = CITY_SERVICES.includes(driver.rideService);
  const now = new Date();
  const openRequests = eligibility.eligible && cityEnabled
    ? await db.cityRideBooking.findMany({
        where: { driverId: null, paymentStatus: "paid", status: "confirmed" },
        orderBy: { createdAt: "asc" },
        take: 30,
      })
    : [];
  // A reserved ride only enters the request feed inside its dispatch window;
  // an immediate ride (no scheduledFor) is always due.
  const requests = openRequests.filter((booking) => isDueForDispatch(booking.scheduledFor, now));
  return {
    eligible: eligibility.eligible,
    cityEnabled,
    assigned: assigned.map((booking) => driverBookingDto(booking, true)),
    requests: requests.map((booking) => driverBookingDto(booking, false)),
  };
}

export async function driverCityRideCommand(driverId: string, bookingId: string, body: Record<string, unknown>) {
  text(bookingId, "City Ride", 4, 80);
  const action = text(body.action, "Action", 4, 20);
  if (!["accept", "start", "complete"].includes(action)) {
    throw new DriverError(400, "INVALID_ACTION", "Unknown City Ride action.");
  }
  let status: string;
  if (action === "accept") {
    await db.$transaction(async (tx) => {
      // Serialize with changes to ride-service preferences and other dispatch paths.
      if (usesRowLocks()) await tx.$queryRaw`SELECT "id" FROM "Driver" WHERE "id" = ${driverId} FOR UPDATE`;
      const driver = await tx.driver.findUniqueOrThrow({
        where: { id: driverId },
        include: { application: { include: { documents: { where: { state: { not: "replaced" } } } } } },
      });
      if (!evaluateDriverApplication(driver.application, driver.status).eligible) {
        throw new DriverError(403, "DRIVER_INELIGIBLE", "Current compliance approval is required to accept City Rides.");
      }
      if (!CITY_SERVICES.includes(driver.rideService)) {
        throw new DriverError(403, "CITY_RIDE_DISABLED", "Enable City Ride in your ride services first.");
      }
      const claimed = await tx.cityRideBooking.updateMany({
        where: { id: bookingId, status: "confirmed", paymentStatus: "paid", driverId: null },
        data: { driverId, status: "driver_assigned" },
      });
      if (claimed.count !== 1) throw stale();
    });
    status = "driver_assigned";
  } else if (action === "start") {
    const started = await db.cityRideBooking.updateMany({
      where: { id: bookingId, driverId, paymentStatus: "paid", status: { in: ["driver_assigned", "confirmed"] } },
      data: { status: "in_progress" },
    });
    if (started.count !== 1) throw stale();
    status = "in_progress";
  } else {
    await db.$transaction(async (tx) => {
      await lockCityRideRow(tx, "CityRideBooking", bookingId);
      const booking = await tx.cityRideBooking.findUnique({ where: { id: bookingId } });
      if (!booking || booking.driverId !== driverId) throw stale();
      await postCityRideCompletion(tx, {
        booking,
        driverId,
        actorId: driverId,
      });
    });
    status = "completed";
  }
  await audit({
    actorId: driverId,
    actorName: "Driver",
    actorRole: "driver",
    action: `city_ride.driver_${action}`,
    entity: "city_ride_booking",
    entityId: bookingId,
    metadata: { status },
  });
  return { ok: true, bookingId, action, status };
}
