/**
 * Mireli Shuttle — scheduled shared vehicle routes sold per seat.
 *
 * A Shuttle is an SGR-style route (stages with per-seat fares) whose
 * departures are anchored on an admin-scheduled time instead of a train. The
 * seat inventory, bookings, payment and allocation are the shared route rails:
 * a shuttle departure is a Trip with no trainId, on a route whose serviceKind
 * is "shuttle".
 */
import { DriverError } from "@/lib/driver/errors";

export const SHUTTLE_SERVICE_KIND = "shuttle";
export const SHUTTLE_DIRECTIONS = ["FROM_TERMINUS", "TO_TERMINUS"] as const;

export type ShuttleDirection = (typeof SHUTTLE_DIRECTIONS)[number];

export function isShuttleRoute(serviceKind: string | null | undefined): boolean {
  return serviceKind === SHUTTLE_SERVICE_KIND;
}

/** A shuttle departure must be scheduled ahead of now and inside the horizon. */
export const SHUTTLE_MIN_LEAD_MINUTES = 30;
export const SHUTTLE_MAX_DAYS_AHEAD = 60;

export function parseShuttleDeparture(departureAt: unknown, now: Date = new Date()): Date {
  let when: Date;
  if (departureAt instanceof Date) when = departureAt;
  else if (typeof departureAt === "string" && departureAt.trim()) when = new Date(departureAt);
  else throw new DriverError(400, "INVALID_DEPARTURE", "Choose a departure date and time.");
  if (!Number.isFinite(when.getTime())) {
    throw new DriverError(400, "INVALID_DEPARTURE", "The departure date and time is not valid.");
  }
  const leadMs = SHUTTLE_MIN_LEAD_MINUTES * 60_000;
  if (when.getTime() < now.getTime() + leadMs) {
    throw new DriverError(400, "SHUTTLE_TOO_SOON", `Departure must be at least ${SHUTTLE_MIN_LEAD_MINUTES} minutes from now.`);
  }
  if (when.getTime() > now.getTime() + SHUTTLE_MAX_DAYS_AHEAD * 24 * 60 * 60_000) {
    throw new DriverError(400, "SHUTTLE_TOO_FAR", `Departure can be at most ${SHUTTLE_MAX_DAYS_AHEAD} days ahead.`);
  }
  return when;
}
