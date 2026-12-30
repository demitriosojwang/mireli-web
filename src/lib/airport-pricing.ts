export const AIRPORT_SERVICE_FEE_AMOUNT = 200;
export const AIRPORT_MIN_FARE_AMOUNT = 298;

const AIRPORT_RATE_PER_KM = 150;
const APPROVED_AIRPORT_VEHICLE_CAPACITIES = [4, 6, 10, 11] as const;

export type AirportTransferFare = {
  ratePerKm: number;
  distanceFare: number;
  totalAmount: number;
  serviceFeeAmount: number;
  vatMinor: number;
  driverPayoutMinor: number;
};

/** Calculate a one-way airport fare from the server-routed road distance. */
export function calculateAirportTransferFare(
  distanceMeters: number,
  vehicleCapacity: number,
): AirportTransferFare {
  if (!Number.isSafeInteger(distanceMeters) || distanceMeters <= 0) {
    throw new RangeError("Airport fare requires a valid road distance in metres.");
  }
  if (!APPROVED_AIRPORT_VEHICLE_CAPACITIES.includes(vehicleCapacity as (typeof APPROVED_AIRPORT_VEHICLE_CAPACITIES)[number])) {
    throw new RangeError("Airport fare requires an approved cab size.");
  }
  const ratePerKm = AIRPORT_RATE_PER_KM;

  const scaledDistance = distanceMeters * ratePerKm;
  if (!Number.isSafeInteger(scaledDistance)) {
    throw new RangeError("Airport fare exceeds the supported amount.");
  }
  const distanceFare = Math.round(scaledDistance / 1000);
  const totalAmount = Math.max(distanceFare, AIRPORT_MIN_FARE_AMOUNT);
  const serviceFeeAmount = AIRPORT_SERVICE_FEE_AMOUNT;
  // Amounts are collected in whole KSh; 16 minor units per KSh is exactly 16%.
  const vatMinor = totalAmount * 16;
  const driverPayoutMinor = totalAmount * 100 - serviceFeeAmount * 100 - vatMinor;
  if (![distanceFare, totalAmount, vatMinor, driverPayoutMinor].every(Number.isSafeInteger) ||
      driverPayoutMinor < 0) {
    throw new RangeError("Airport fare cannot produce a valid driver payout.");
  }
  return { ratePerKm, distanceFare, totalAmount, serviceFeeAmount, vatMinor, driverPayoutMinor };
}
