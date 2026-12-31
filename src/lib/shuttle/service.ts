/**
 * Mireli Shuttle — scheduled shared vehicle routes sold per seat.
 *
 * A Shuttle departure is a Trip on a route whose serviceKind is "shuttle":
 * no train anchor, an admin-chosen departure time and a capacity. Seat
 * inventory, booking, payment and allocation are the shared route rails.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { nairobiDayRange } from "@/lib/nairobi-time";
import { parseShuttleDeparture, SHUTTLE_SERVICE_KIND } from "./departures";

type Actor = { id: string; name: string };

/** Public: bookable shuttle departures for a date, optionally one route. */
export async function listShuttleDepartures(input: { date: string; routeId?: string | null }) {
  let dayStart: Date;
  let dayEnd: Date;
  try {
    ({ start: dayStart, end: dayEnd } = nairobiDayRange(input.date));
  } catch {
    throw new DriverError(400, "INVALID_DATE", "Choose a valid travel date.");
  }
  const trips = await db.trip.findMany({
    where: {
      ...(input.routeId ? { routeId: input.routeId } : {}),
      trainId: null,
      shuttleSlotId: null,
      departureAt: { gte: dayStart, lt: dayEnd },
      status: { in: ["scheduled", "locked", "departed"] },
      route: {
        is: {
          active: true,
          serviceKind: SHUTTLE_SERVICE_KIND,
          stages: { some: { order: { gt: 0 }, fare: { gt: 0 } } },
        },
      },
    },
    orderBy: { departureAt: "asc" },
    select: {
      id: true,
      routeId: true,
      direction: true,
      departureAt: true,
      status: true,
      capacity: true,
      bookedSeats: true,
      route: { select: { id: true, name: true, durationMinutes: true } },
      bookings: {
        where: { status: { in: ["awaiting_payment", "confirmed", "boarded", "completed"] } },
        select: { seats: true, isCharter: true },
      },
    },
  });
  return trips.map((trip) => {
    const booked = trip.bookings.some((b) => b.isCharter)
      ? trip.capacity
      : trip.bookings.reduce((sum, b) => sum + b.seats, 0);
    return {
      id: trip.id,
      routeId: trip.routeId,
      routeName: trip.route.name,
      durationMinutes: trip.route.durationMinutes,
      direction: trip.direction,
      departureAt: trip.departureAt.toISOString(),
      status: trip.status,
      capacity: trip.capacity,
      seatsLeft: Math.max(trip.capacity - booked, 0),
    };
  });
}

/** Admin: schedule a shuttle departure on a shuttle route. */
export async function scheduleShuttleDeparture(input: {
  routeId: unknown;
  direction: unknown;
  departureAt: unknown;
  capacity: unknown;
  actor: Actor;
  now?: Date;
}) {
  const routeId = text(input.routeId, "Route", 4, 80);
  const direction = input.direction === "TO_TERMINUS" ? "TO_TERMINUS" : "FROM_TERMINUS";
  const capacity = input.capacity === undefined ? 14 : Number(input.capacity);
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 60) {
    throw new DriverError(400, "INVALID_CAPACITY", "Seats must be a whole number between 1 and 60.");
  }
  const when = parseShuttleDeparture(input.departureAt, input.now ?? new Date());
  const route = await db.route.findUnique({ where: { id: routeId } });
  if (!route) throw new DriverError(404, "NOT_FOUND", "Shuttle route not found.");
  if (route.serviceKind !== SHUTTLE_SERVICE_KIND) {
    throw new DriverError(409, "NOT_A_SHUTTLE_ROUTE", "That route is not a Mireli Shuttle route.");
  }
  if (!route.active) {
    throw new DriverError(409, "ROUTE_INACTIVE", "Publish the shuttle route before scheduling departures.");
  }
  const duplicate = await db.trip.findFirst({
    where: { routeId, direction, trainId: null, departureAt: when },
    select: { id: true },
  });
  if (duplicate) throw new DriverError(409, "DEPARTURE_EXISTS", "A shuttle already leaves at that time.");
  const trip = await db.trip.create({
    data: { routeId, direction, departureAt: when, capacity, trainId: null, shuttleSlotId: null, source: "schedule" },
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.name,
    actorRole: "admin",
    action: "shuttle.departure_scheduled",
    entity: "trip",
    entityId: trip.id,
    metadata: { routeId, direction, departureAt: when.toISOString(), capacity },
  });
  return {
    id: trip.id,
    routeId: trip.routeId,
    direction: trip.direction,
    departureAt: trip.departureAt.toISOString(),
    capacity: trip.capacity,
    status: trip.status,
  };
}
