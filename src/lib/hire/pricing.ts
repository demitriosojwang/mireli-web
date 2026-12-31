/**
 * Mireli Hire pricing engine — hourly and full-day chauffeured vehicles.
 *
 * All amounts are integer minor units (KSh × 100). Every step uses BigInt so
 * no floating-point error can enter a fare.
 *
 * Rate shape (a versioned Hire FareRule, approved + activated by finance):
 *   hourlyRateMinor      charge per booked hour
 *   minimumHours         the shortest bookable hire (e.g. 4 hours)
 *   includedKmPerHour    kilometres included per booked hour
 *   excessKmRateMinor    charge per kilometre beyond the included distance
 *   accessFeeBps          Mireli access fee on the driver fare (800 = 8%)
 *   minimumAccessFeeMinor floor for the access fee
 *   roundingIncrementMinor  round the access fee up to this step (0 = none)
 *
 * Rules:
 *   billable hours  = max(requested hours, minimum hours)
 *   base            = hourly rate × billable hours
 *   included km     = included km per hour × billable hours
 *   excess charge   = ceil(max(0, distance km − included km) × excess km rate)
 *   driver fare     = base + excess charge
 *   access fee      = max(minimum access fee, roundUp(driver fare × bps))
 *   total           = driver fare + access fee, paid before the hire starts
 *
 * No rate is invented here: a Hire tariff is only ever the owner's approved
 * version stored in FareRule (service "hire").
 */
import { CURRENCY_CODE, MINOR_PER_KSH, parseDistanceKmToMeters } from "@/lib/city-ride-pricing";

export const MAX_HIRE_MINOR = 2_000_000_000;
export const MAX_HIRE_HOURS = 72;
export const MAX_HIRE_DISTANCE_METERS = 5_000_000;

export type HireTariff = {
  hourlyRateMinor: number;
  minimumHours: number;
  includedKmPerHour: number;
  excessKmRateMinor: number;
  accessFeeBps: number;
  minimumAccessFeeMinor: number;
  roundingIncrementMinor: number;
};

export type HireFareQuote = {
  currency: typeof CURRENCY_CODE;
  requestedHours: number;
  billableHours: number;
  minimumHoursApplied: boolean;
  distanceMeters: number;
  baseChargeMinor: number;
  includedKm: number;
  excessMeters: number;
  excessChargeMinor: number;
  driverFareMinor: number;
  accessFeeBeforeRoundingMinor: number;
  accessFeeRoundedUpMinor: number;
  minimumAccessFeeApplied: boolean;
  accessFeeMinor: number;
  totalMinor: number;
  tariff: HireTariff;
};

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
  if (value > BigInt(MAX_HIRE_MINOR)) {
    throw new RangeError(`${label} exceeds the supported amount.`);
  }
  return Number(value);
}

/** Validate every admin-configurable Hire tariff field. Throws RangeError. */
export function validateHireTariff(input: unknown): HireTariff {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new RangeError("Hire tariff must be an object.");
  }
  const raw = input as Record<string, unknown>;
  const hourlyRateMinor = raw.hourlyRateMinor;
  const minimumHours = raw.minimumHours;
  const includedKmPerHour = raw.includedKmPerHour;
  const excessKmRateMinor = raw.excessKmRateMinor;
  const accessFeeBps = raw.accessFeeBps;
  const minimumAccessFeeMinor = raw.minimumAccessFeeMinor;
  const roundingIncrementMinor = raw.roundingIncrementMinor;

  if (!isSafeInt(hourlyRateMinor) || hourlyRateMinor < 1 || hourlyRateMinor > MAX_HIRE_MINOR) {
    throw new RangeError("Hourly rate is invalid.");
  }
  if (!isSafeInt(minimumHours) || minimumHours < 1 || minimumHours > MAX_HIRE_HOURS) {
    throw new RangeError("Minimum hours is invalid.");
  }
  if (!isSafeInt(includedKmPerHour) || includedKmPerHour < 0 || includedKmPerHour > 1_000) {
    throw new RangeError("Included kilometres per hour is invalid.");
  }
  if (!isSafeInt(excessKmRateMinor) || excessKmRateMinor < 0 || excessKmRateMinor > MAX_HIRE_MINOR) {
    throw new RangeError("Excess kilometre rate is invalid.");
  }
  if (!isSafeInt(accessFeeBps) || accessFeeBps < 0 || accessFeeBps > 10_000) {
    throw new RangeError("Access fee percentage must be between 0% and 100%.");
  }
  if (!isSafeInt(minimumAccessFeeMinor) || minimumAccessFeeMinor < 0 || minimumAccessFeeMinor > MAX_HIRE_MINOR) {
    throw new RangeError("Minimum access fee is invalid.");
  }
  if (!isSafeInt(roundingIncrementMinor) || roundingIncrementMinor < 0 || roundingIncrementMinor > MAX_HIRE_MINOR) {
    throw new RangeError("Rounding increment is invalid.");
  }
  return {
    hourlyRateMinor,
    minimumHours,
    includedKmPerHour,
    excessKmRateMinor,
    accessFeeBps,
    minimumAccessFeeMinor,
    roundingIncrementMinor,
  };
}

/** Parse the stored Hire tariff JSON snapshot. */
export function parseHireTariff(json: string): HireTariff {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new RangeError("Stored Hire tariff is not valid JSON.");
  }
  return validateHireTariff(parsed);
}

/** Parse a whole number of booked hours ("4", 4) and validate the range. */
export function parseHireHours(value: unknown): number {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,3}$/.test(raw)) {
    throw new RangeError("Hours must be a whole number.");
  }
  const hours = Number(raw);
  if (hours < 1 || hours > MAX_HIRE_HOURS) {
    throw new RangeError(`Hours must be between 1 and ${MAX_HIRE_HOURS}.`);
  }
  return hours;
}

/** Calculate every step of a Hire fare from booked hours and a road distance. */
export function calculateHireFare(
  tariffInput: HireTariff,
  hoursInput: number,
  distanceMeters: number,
): HireFareQuote {
  const tariff = validateHireTariff(tariffInput);
  if (!isSafeInt(hoursInput) || hoursInput < 1 || hoursInput > MAX_HIRE_HOURS) {
    throw new RangeError(`Hours must be between 1 and ${MAX_HIRE_HOURS}.`);
  }
  if (!isSafeInt(distanceMeters) || distanceMeters < 1 || distanceMeters > MAX_HIRE_DISTANCE_METERS) {
    throw new RangeError("Distance must be a positive whole number of metres.");
  }

  const minimumHoursApplied = hoursInput < tariff.minimumHours;
  const billableHours = minimumHoursApplied ? tariff.minimumHours : hoursInput;
  const baseCharge = BigInt(tariff.hourlyRateMinor) * BigInt(billableHours);
  const includedKm = tariff.includedKmPerHour * billableHours;
  const includedMeters = BigInt(includedKm) * METERS_PER_KM;
  const distance = BigInt(distanceMeters);
  const excessMeters = distance > includedMeters ? Number(distance - includedMeters) : 0;
  const excessCharge = ceilDiv(BigInt(excessMeters) * BigInt(tariff.excessKmRateMinor), METERS_PER_KM);
  const driverFare = baseCharge + excessCharge;
  const accessFeeRaw = ceilDiv(driverFare * BigInt(tariff.accessFeeBps), BPS_DENOMINATOR);
  const increment = BigInt(tariff.roundingIncrementMinor);
  const accessFeeRounded = increment > ZERO ? ceilDiv(accessFeeRaw, increment) * increment : accessFeeRaw;
  const minimumAccessFee = BigInt(tariff.minimumAccessFeeMinor);
  const minimumAccessFeeApplied = accessFeeRounded < minimumAccessFee;
  const accessFee = minimumAccessFeeApplied ? minimumAccessFee : accessFeeRounded;
  const total = driverFare + accessFee;

  return {
    currency: CURRENCY_CODE,
    requestedHours: hoursInput,
    billableHours,
    minimumHoursApplied,
    distanceMeters,
    baseChargeMinor: asMinorResult(baseCharge, "Base charge"),
    includedKm,
    excessMeters,
    excessChargeMinor: asMinorResult(excessCharge, "Excess charge"),
    driverFareMinor: asMinorResult(driverFare, "Driver fare"),
    accessFeeBeforeRoundingMinor: asMinorResult(accessFeeRaw, "Access fee"),
    accessFeeRoundedUpMinor: asMinorResult(accessFeeRounded, "Rounded access fee"),
    minimumAccessFeeApplied,
    accessFeeMinor: asMinorResult(accessFee, "Access fee"),
    totalMinor: asMinorResult(total, "Passenger total"),
    tariff,
  };
}

/** Convenience for callers working in kilometres. */
export function calculateHireFareKm(
  tariff: HireTariff,
  hours: number,
  distanceKm: string | number,
): HireFareQuote {
  return calculateHireFare(tariff, hours, parseDistanceKmToMeters(distanceKm));
}
