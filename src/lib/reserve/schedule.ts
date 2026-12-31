/**
 * Mireli Reserve — scheduled private rides.
 *
 * A Reserve booking is the same City Ride engine (same tariff, same quote,
 * same payment, same driver flow) with a pickup time the passenger chooses.
 * These pure rules validate that pickup time before anything is quoted or
 * charged, so no reservation can be created for the past or too far ahead.
 */
import { DriverError } from "@/lib/driver/errors";

/** A Reserve pickup must be at least this far ahead (minutes). */
export const RESERVE_MIN_LEAD_MINUTES = 30;
/** A Reserve pickup can be at most this many days ahead. */
export const RESERVE_MAX_DAYS_AHEAD = 90;
/** A scheduled ride appears in a driver's request feed this long before pickup. */
export const RESERVE_DISPATCH_WINDOW_MINUTES = 90;

export type ReserveSchedule = {
  scheduledFor: Date;
};

/**
 * Parse and validate a scheduled pickup time.
 * Accepts an ISO 8601 string or a Date; rejects past times, times inside the
 * lead window, and times beyond the booking horizon.
 */
export function parseReserveSchedule(input: unknown, now: Date = new Date()): ReserveSchedule {
  let scheduledFor: Date;
  if (input instanceof Date) {
    scheduledFor = input;
  } else if (typeof input === "string" && input.trim()) {
    scheduledFor = new Date(input);
  } else {
    throw new DriverError(400, "INVALID_SCHEDULE", "Choose a pickup date and time for this reservation.");
  }
  if (!Number.isFinite(scheduledFor.getTime())) {
    throw new DriverError(400, "INVALID_SCHEDULE", "The pickup date and time is not valid.");
  }
  const leadMs = RESERVE_MIN_LEAD_MINUTES * 60_000;
  if (scheduledFor.getTime() < now.getTime() + leadMs) {
    throw new DriverError(
      400,
      "RESERVE_TOO_SOON",
      `Pickup must be at least ${RESERVE_MIN_LEAD_MINUTES} minutes from now.`,
    );
  }
  const maxMs = RESERVE_MAX_DAYS_AHEAD * 24 * 60 * 60_000;
  if (scheduledFor.getTime() > now.getTime() + maxMs) {
    throw new DriverError(
      400,
      "RESERVE_TOO_FAR",
      `Pickup can be at most ${RESERVE_MAX_DAYS_AHEAD} days ahead.`,
    );
  }
  return { scheduledFor };
}

/**
 * Whether a scheduled ride should be visible to drivers now: an immediate ride
 * (no scheduledFor) is always due, a scheduled one only inside the dispatch
 * window so a ride three days out does not sit in the request feed.
 */
export function isDueForDispatch(scheduledFor: Date | null | undefined, now: Date = new Date()): boolean {
  if (!scheduledFor) return true;
  const windowMs = RESERVE_DISPATCH_WINDOW_MINUTES * 60_000;
  return scheduledFor.getTime() <= now.getTime() + windowMs;
}
