/**
 * City Ride pricing engine — specification from Mireli_City_Rides_Breakdown.xlsx.
 *
 * Draft pilot rates (all stored in integer minor units, KSh × 100):
 *   - KSh 100 per km
 *   - KSh 250 minimum driver fare
 *   - 8% Mireli access fee of the driver fare
 *   - KSh 50 minimum access fee
 *   - access fee rounded upward to the nearest KSh 10 (0 = no rounding)
 *
 * Rules:
 *   driver fare = max(minimum driver fare, distance km × per-km rate)
 *   access fee  = max(minimum access fee, roundUp(driver fare × 8%, rounding))
 *   total       = driver fare + access fee
 *
 * The access fee is always added on top. It is never deducted from the driver
 * fare. Waiting, tolls, traffic and night surcharges are not part of this
 * model. All arithmetic uses BigInt so no floating-point error can enter a fare.
 */

export const CURRENCY_CODE = "KES";
export const MINOR_PER_KSH = 100;
/** Largest amount the database Int columns can hold safely. */
export const MAX_CITY_RIDE_MINOR = 2_000_000_000;
export const MAX_CITY_RIDE_DISTANCE_METERS = 5_000_000;

export type CityRideTariff = {
  perKmRateMinor: number;
  minimumDriverFareMinor: number;
  accessFeeBps: number; // 800 = 8%
  minimumAccessFeeMinor: number;
  roundingIncrementMinor: number; // 0 = no rounding
};

export type CityRideFareQuote = {
  currency: typeof CURRENCY_CODE;
  distanceMeters: number;
  distanceChargeMinor: number;
  minimumApplied: boolean;
  driverFareMinor: number;
  accessFeeBeforeRoundingMinor: number;
  accessFeeRoundedUpMinor: number;
  minimumAccessFeeApplied: boolean;
  accessFeeMinor: number;
  totalMinor: number;
  tariff: CityRideTariff;
};

/** Draft pilot tariff from the spreadsheets. Not approved and not live. */
export const DRAFT_CITY_RIDE_PILOT: Readonly<CityRideTariff> = Object.freeze({
  perKmRateMinor: 100 * MINOR_PER_KSH,
  minimumDriverFareMinor: 250 * MINOR_PER_KSH,
  accessFeeBps: 800,
  minimumAccessFeeMinor: 50 * MINOR_PER_KSH,
  roundingIncrementMinor: 10 * MINOR_PER_KSH,
});

const ZERO = BigInt(0);
const ONE = BigInt(1);
const BPS_DENOMINATOR = BigInt(10_000);
const METERS_PER_KM = BigInt(1_000);

function isSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - ONE) / denominator;
}

function asMinorResult(value: bigint, label: string): number {
  if (value > BigInt(MAX_CITY_RIDE_MINOR)) {
    throw new RangeError(`${label} exceeds the supported amount.`);
  }
  return Number(value);
}

/** Validate all five admin-configurable parameters. Throws RangeError. */
export function validateCityRideTariff(input: unknown): CityRideTariff {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new RangeError("City Ride tariff must be an object.");
  }
  const raw = input as Record<string, unknown>;
  const perKmRateMinor = raw.perKmRateMinor;
  const minimumDriverFareMinor = raw.minimumDriverFareMinor;
  const accessFeeBps = raw.accessFeeBps;
  const minimumAccessFeeMinor = raw.minimumAccessFeeMinor;
  const roundingIncrementMinor = raw.roundingIncrementMinor;

  if (!isSafeInt(perKmRateMinor) || perKmRateMinor < 0 || perKmRateMinor > MAX_CITY_RIDE_MINOR) {
    throw new RangeError("Per-km rate is invalid.");
  }
  if (!isSafeInt(minimumDriverFareMinor) || minimumDriverFareMinor < 0 || minimumDriverFareMinor > MAX_CITY_RIDE_MINOR) {
    throw new RangeError("Minimum driver fare is invalid.");
  }
  if (!isSafeInt(accessFeeBps) || accessFeeBps < 0 || accessFeeBps > 10_000) {
    throw new RangeError("Access fee percentage must be between 0% and 100%.");
  }
  if (!isSafeInt(minimumAccessFeeMinor) || minimumAccessFeeMinor < 0 || minimumAccessFeeMinor > MAX_CITY_RIDE_MINOR) {
    throw new RangeError("Minimum access fee is invalid.");
  }
  if (!isSafeInt(roundingIncrementMinor) || roundingIncrementMinor < 0 || roundingIncrementMinor > MAX_CITY_RIDE_MINOR) {
    throw new RangeError("Rounding increment is invalid.");
  }
  return {
    perKmRateMinor,
    minimumDriverFareMinor,
    accessFeeBps,
    minimumAccessFeeMinor,
    roundingIncrementMinor,
  };
}

/** Parse the stored tariff JSON snapshot. */
export function parseCityRideTariff(json: string): CityRideTariff {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new RangeError("Stored City Ride tariff is not valid JSON.");
  }
  return validateCityRideTariff(parsed);
}

/** Exact decimal kilometres ("7", "7.5", 7.25) to whole metres. */
export function parseDistanceKmToMeters(value: string | number): number {
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!/^\d{1,5}(\.\d{1,3})?$/.test(raw)) {
    throw new RangeError("Distance must be a non-negative number of kilometres with up to 3 decimals.");
  }
  const [whole, fraction = ""] = raw.split(".");
  const meters = BigInt(whole) * METERS_PER_KM + BigInt(fraction.padEnd(3, "0"));
  if (meters < ONE || meters > BigInt(MAX_CITY_RIDE_DISTANCE_METERS)) {
    throw new RangeError("Distance is outside the supported range.");
  }
  return Number(meters);
}

/** Calculate every step of a City Ride fare from a road distance in metres. */
export function calculateCityRideFare(
  tariffInput: CityRideTariff,
  distanceMeters: number,
): CityRideFareQuote {
  const tariff = validateCityRideTariff(tariffInput);
  if (!isSafeInt(distanceMeters) || distanceMeters < 1 || distanceMeters > MAX_CITY_RIDE_DISTANCE_METERS) {
    throw new RangeError("Distance must be a positive whole number of metres.");
  }

  const distance = BigInt(distanceMeters);
  const perKmRate = BigInt(tariff.perKmRateMinor);
  const distanceCharge = ceilDiv(distance * perKmRate, METERS_PER_KM);
  const minimumFare = BigInt(tariff.minimumDriverFareMinor);
  const minimumApplied = distanceCharge < minimumFare;
  const driverFare = minimumApplied ? minimumFare : distanceCharge;

  // Round the percentage fee up to the nearest minor unit (0.01 KSh) so the
  // exact fee never loses a fraction; the destination rounding step follows.
  const accessFeeRaw = ceilDiv(driverFare * BigInt(tariff.accessFeeBps), BPS_DENOMINATOR);
  const increment = BigInt(tariff.roundingIncrementMinor);
  const accessFeeRounded = increment > ZERO ? ceilDiv(accessFeeRaw, increment) * increment : accessFeeRaw;
  const minimumAccessFee = BigInt(tariff.minimumAccessFeeMinor);
  const minimumAccessFeeApplied = accessFeeRounded < minimumAccessFee;
  const accessFee = minimumAccessFeeApplied ? minimumAccessFee : accessFeeRounded;
  const total = driverFare + accessFee;

  return {
    currency: CURRENCY_CODE,
    distanceMeters,
    distanceChargeMinor: asMinorResult(distanceCharge, "Distance charge"),
    minimumApplied,
    driverFareMinor: asMinorResult(driverFare, "Driver fare"),
    accessFeeBeforeRoundingMinor: asMinorResult(accessFeeRaw, "Access fee"),
    accessFeeRoundedUpMinor: asMinorResult(accessFeeRounded, "Rounded access fee"),
    minimumAccessFeeApplied,
    accessFeeMinor: asMinorResult(accessFee, "Access fee"),
    totalMinor: asMinorResult(total, "Passenger total"),
    tariff,
  };
}

/** Convenience helper for kilometric callers (e.g. tests and the fare table). */
export function calculateCityRideFareKm(
  tariffInput: CityRideTariff,
  distanceKm: string | number,
): CityRideFareQuote {
  return calculateCityRideFare(tariffInput, parseDistanceKmToMeters(distanceKm));
}

/** Format integer minor units for display, e.g. 76000 → "KSh 760". */
export function formatKshMinor(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / MINOR_PER_KSH);
  const cents = abs % MINOR_PER_KSH;
  return `${sign}KSh ${whole.toLocaleString("en-KE")}${cents ? `.${String(cents).padStart(2, "0")}` : ""}`;
}

/** Administrative summary for a batch of identical rides (pre-reconciliation). */
export function summariseCityRideBatch(quote: CityRideFareQuote, rides: number) {
  if (!isSafeInt(rides) || rides < 1 || rides > 1_000_000) {
    throw new RangeError("Ride count must be a positive whole number.");
  }
  return {
    rides,
    collectedMinor: quote.totalMinor * rides,
    driverPayableMinor: quote.driverFareMinor * rides,
    grossAccessFeeRevenueMinor: quote.accessFeeMinor * rides,
  };
}
