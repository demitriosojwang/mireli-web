export const AIRPORT_SERVICE_FEE_AMOUNT = 250;
export const AIRPORT_MIN_FARE_AMOUNT = 298;

const AIRPORT_RATE_PER_KM: Record<number, number> = {
  4: 150,
  6: 216,
  10: 216,
  11: 216,
};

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
  const ratePerKm = AIRPORT_RATE_PER_KM[vehicleCapacity];
  if (!ratePerKm) throw new RangeError("Airport fare requires an approved cab size.");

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
