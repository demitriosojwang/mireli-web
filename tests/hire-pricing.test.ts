import { describe, expect, it } from "vitest";
import {
  calculateHireFare,
  calculateHireFareKm,
  parseHireHours,
  parseHireTariff,
  validateHireTariff,
  type HireTariff,
} from "@/lib/hire/pricing";

// Illustrative tariff used only by this test (not a live rate).
const tariff: HireTariff = {
  hourlyRateMinor: 300_000,      // KSh 3,000 / hour
  minimumHours: 4,               // 4-hour minimum
  includedKmPerHour: 25,         // 25 km included per booked hour
  excessKmRateMinor: 10_000,     // KSh 100 / excess km
  accessFeeBps: 800,             // 8%
  minimumAccessFeeMinor: 50_000, // KSh 50 min access fee
  roundingIncrementMinor: 1_000, // round the fee up to KSh 10
};

describe("Mireli Hire pricing", () => {
  it("bills a 4-hour hire inside the included kilometres", () => {
    const q = calculateHireFare(tariff, 4, 80_000); // 80 km < 100 km included
    expect(q.billableHours).toBe(4);
    expect(q.minimumHoursApplied).toBe(false);
    expect(q.baseChargeMinor).toBe(1_200_000);
    expect(q.excessChargeMinor).toBe(0);
    expect(q.driverFareMinor).toBe(1_200_000);
    expect(q.accessFeeMinor).toBe(96_000);
    expect(q.totalMinor).toBe(1_296_000);
  });

  it("applies the minimum hours when fewer are requested", () => {
    const q = calculateHireFare(tariff, 2, 50_000);
    expect(q.minimumHoursApplied).toBe(true);
    expect(q.billableHours).toBe(4);
    expect(q.baseChargeMinor).toBe(1_200_000);
  });

  it("charges the excess kilometres beyond what is included", () => {
    // 4 h × 25 km = 100 km included; 130 km means 30 km excess at KSh 100
    const q = calculateHireFareKm(tariff, 4, "130");
    expect(q.includedKm).toBe(100);
    expect(q.excessMeters).toBe(30_000);
    expect(q.excessChargeMinor).toBe(300_000);
    expect(q.driverFareMinor).toBe(1_500_000);
  });

  it("never lets a minimum access fee be undercut", () => {
    const q = calculateHireFare({ ...tariff, hourlyRateMinor: 1_000, minimumHours: 1, includedKmPerHour: 1_000 }, 1, 5_000);
    expect(q.minimumAccessFeeApplied).toBe(true);
    expect(q.accessFeeMinor).toBe(50_000);
  });

  it("rejects invalid hours, distances and tariffs", () => {
    expect(() => calculateHireFare(tariff, 0, 10_000)).toThrow(RangeError);
    expect(() => parseHireHours("0")).toThrow(RangeError);
    expect(() => parseHireHours("4.5")).toThrow(RangeError);
    expect(() => validateHireTariff({ ...tariff, hourlyRateMinor: -1 })).toThrow(RangeError);
    expect(() => parseHireTariff("nope")).toThrow(RangeError);
  });

  it("is exact on the excess-kilometre ceiling (no partial km is lost)", () => {
    // 100 km included; 501 m excess at KSh 100/km → KSh 50.10 exact (no ceil to a whole km)
    const q = calculateHireFare(tariff, 4, 100_501);
    expect(q.excessMeters).toBe(501);
    expect(q.excessChargeMinor).toBe(5_010);
  });
});
