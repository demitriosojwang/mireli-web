import { calculateOffstageSurcharge } from "@/lib/pricing";

/** Premium uplift charged per seat for custom-address charters. */
export const CHARTER_PER_SEAT_AMOUNT = 100;

/** Mireli's access fee on a charter at a desired location: 7% of the base fare. */
export const CHARTER_ACCESS_FEE_BPS = 700;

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
 * configured destination stage fare is per seat; KSh 100 is added per seat and
 * every extra kilometre costs KSh 25 per seat, per the owner's pricing sheet.
 * Its Mireli fee is the 7% access fee, not the KSh 50 seat fee.
 */
export function calculateCharterFare(capacity: number, stageFare: number, distanceMeters = 0): number {
  if (!Number.isSafeInteger(capacity) || capacity < 1 ||
      !Number.isSafeInteger(stageFare) || stageFare < 0) {
    throw new RangeError("Charter fare requires a valid vehicle capacity and stage fare.");
  }

  const surchargePerSeat = calculateOffstageSurcharge(distanceMeters);
  const total = capacity * (stageFare + CHARTER_PER_SEAT_AMOUNT + surchargePerSeat);
  if (!Number.isSafeInteger(total)) {
    throw new RangeError("Charter fare exceeds the supported amount.");
  }
  return total;
}

/** Mireli's access fee on a desired-location charter (whole shillings, .5 up). */
export function calculateCharterAccessFee(baseFare: number): number {
  if (!Number.isSafeInteger(baseFare) || baseFare < 0) {
    throw new RangeError("Charter access fee requires a valid base fare.");
  }
  const fee = Math.round(baseFare * CHARTER_ACCESS_FEE_BPS / 10000);
  if (!Number.isSafeInteger(fee)) {
    throw new RangeError("Charter access fee exceeds the supported amount.");
  }
  return fee;
}

export type CharterAtLocationQuote = {
  distanceMeters: number;
  surchargePerSeat: number;
  ratePerSeat: number;
  baseFare: number;
  accessFeeAmount: number;
  totalAmount: number;
  vatMinor: number;
  driverPayoutMinor: number;
  driverPayoutAmount: number;
};

/**
 * Private charter at a desired location, exactly as the owner's sheet writes it:
 *
 *   rate per seat = stage fare + 100 + 25 × extra km
 *   base fare     = rate per seat × vehicle seats
 *   passenger pays = base fare + 7% access fee (VAT-inclusive)
 *   VAT           = 16% of what the passenger pays, withheld from the driver side
 *   driver        = passenger pays − VAT − 7% access fee
 */
export function calculateCharterAtLocationFare(params: {
  capacity: number;
  stageFare: number;
  distanceMeters: number;
}): CharterAtLocationQuote {
  const { capacity, stageFare, distanceMeters } = params;
  if (!Number.isSafeInteger(stageFare) || stageFare < 1) {
    throw new RangeError("Charter price requires a valid per-seat stage fare.");
  }
  const surchargePerSeat = calculateOffstageSurcharge(distanceMeters);
  const ratePerSeat = stageFare + CHARTER_PER_SEAT_AMOUNT + surchargePerSeat;
  const baseFare = calculateCharterFare(capacity, stageFare, distanceMeters);
  const accessFeeAmount = calculateCharterAccessFee(baseFare);
  const totalAmount = baseFare + accessFeeAmount;
  // The price is VAT-inclusive: 16% is withheld from the driver's side, never
  // added on top of what the passenger agreed to pay.
  const vatMinor = totalAmount * 16;
  const driverPayoutMinor = totalAmount * 100 - accessFeeAmount * 100 - vatMinor;
  if (!Number.isSafeInteger(ratePerSeat * capacity) ||
      !Number.isSafeInteger(totalAmount) ||
      !Number.isSafeInteger(vatMinor) ||
      !Number.isSafeInteger(driverPayoutMinor) ||
      driverPayoutMinor < 0) {
    throw new RangeError("Charter price exceeds the supported amount.");
  }
  return {
    distanceMeters,
    surchargePerSeat,
    ratePerSeat,
    baseFare,
    accessFeeAmount,
    totalAmount,
    vatMinor,
    driverPayoutMinor,
    driverPayoutAmount: driverPayoutMinor / 100,
  };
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
