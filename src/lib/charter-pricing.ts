/** Premium uplift charged per seat for custom-address charters. */
export const CHARTER_PER_SEAT_AMOUNT = 100;

/** The approved-stage charter keeps its driver fare separate from Mireli's
 * per-seat fee so VAT can be withheld from driver fares only. */
export function calculateStageCharterDriverFare(capacity: number, stageFare: number): number {
  if (!Number.isSafeInteger(capacity) || capacity < 1 ||
      !Number.isSafeInteger(stageFare) || stageFare < 0) {
    throw new RangeError("Stage charter fare requires a valid vehicle capacity and stage fare.");
  }
  const total = capacity * stageFare;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError("Stage charter fare exceeds the supported amount.");
  }
  return total;
}

/**
 * A custom-address charter reserves every seat in the assigned vehicle. The
 * configured destination stage fare is per seat; KSh 100 is added per seat.
 * Its one KSh 50 fee line is accounted for inside the 10% share.
 */
export function calculateCharterFare(capacity: number, stageFare: number): number {
  if (!Number.isSafeInteger(capacity) || capacity < 1 ||
      !Number.isSafeInteger(stageFare) || stageFare < 0) {
    throw new RangeError("Charter fare requires a valid vehicle capacity and stage fare.");
  }

  const total = capacity * (stageFare + CHARTER_PER_SEAT_AMOUNT);
  if (!Number.isSafeInteger(total)) {
    throw new RangeError("Charter fare exceeds the supported amount.");
  }
  return total;
}

/** Mireli's share of a premium custom-address charter, including its fee line. */
export function calculateCharterPlatformShare(charterFare: number, rateBps: number): number {
  if (!Number.isSafeInteger(charterFare) || charterFare < 0 ||
      !Number.isInteger(rateBps) || rateBps < 0 || rateBps > 10000 ||
      !Number.isSafeInteger(charterFare * rateBps)) {
    throw new RangeError("Charter platform share requires a valid fare and commission rate.");
  }
  return Math.round(charterFare * rateBps / 10000);
}
