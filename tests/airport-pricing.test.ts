import { describe, expect, it } from "vitest";
import { calculateAirportTransferFare } from "@/lib/airport-pricing";

describe("airport transfer pricing", () => {
  it("prices a 4-seat transfer at KSh 150 per road kilometre before payout deductions", () => {
    expect(calculateAirportTransferFare(10_000, 4)).toEqual({
      ratePerKm: 150,
      distanceFare: 1_500,
      totalAmount: 1_500,
      serviceFeeAmount: 200,
      vatMinor: 24_000,
      driverPayoutMinor: 106_000,
    });
  });

  it.each([4, 6, 10, 11])("uses KSh 150 per km for a %i-seat vehicle", (capacity) => {
    expect(calculateAirportTransferFare(10_000, capacity)).toMatchObject({
      ratePerKm: 150,
      distanceFare: 1_500,
      totalAmount: 1_500,
      serviceFeeAmount: 200,
      vatMinor: 24_000,
      driverPayoutMinor: 106_000,
    });
  });

  it("enforces the approved KSh 298 minimum and calculates the payout in exact minor units", () => {
    expect(calculateAirportTransferFare(1_000, 4)).toMatchObject({
      distanceFare: 150,
      totalAmount: 298,
      serviceFeeAmount: 200,
      vatMinor: 4_768,
      driverPayoutMinor: 5_032,
    });
  });

  it("rejects missing distance and unapproved vehicle sizes", () => {
    expect(() => calculateAirportTransferFare(0, 4)).toThrow(RangeError);
    expect(() => calculateAirportTransferFare(1_000, 7)).toThrow(RangeError);
  });
});
