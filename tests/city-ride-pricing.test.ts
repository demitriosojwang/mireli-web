import { describe, expect, it } from "vitest";
import {
  DRAFT_CITY_RIDE_PILOT,
  calculateCityRideFare,
  calculateCityRideFareKm,
  formatKshMinor,
  parseCityRideTariff,
  parseDistanceKmToMeters,
  summariseCityRideBatch,
  validateCityRideTariff,
} from "@/lib/city-ride-pricing";

const KSH = 100;

/** Every row of the co-founder spreadsheet's Fare Table, transcribed in KSh. */
const FARE_TABLE = [
  { km: 1, distanceCharge: 100, minimumUsed: true, driverFare: 250, feeBeforeRounding: 20, accessFee: 50, total: 300 },
  { km: 2, distanceCharge: 200, minimumUsed: true, driverFare: 250, feeBeforeRounding: 20, accessFee: 50, total: 300 },
  { km: 3, distanceCharge: 300, minimumUsed: false, driverFare: 300, feeBeforeRounding: 24, accessFee: 50, total: 350 },
  { km: 4, distanceCharge: 400, minimumUsed: false, driverFare: 400, feeBeforeRounding: 32, accessFee: 50, total: 450 },
  { km: 5, distanceCharge: 500, minimumUsed: false, driverFare: 500, feeBeforeRounding: 40, accessFee: 50, total: 550 },
  { km: 6, distanceCharge: 600, minimumUsed: false, driverFare: 600, feeBeforeRounding: 48, accessFee: 50, total: 650 },
  { km: 7, distanceCharge: 700, minimumUsed: false, driverFare: 700, feeBeforeRounding: 56, accessFee: 60, total: 760 },
  { km: 8, distanceCharge: 800, minimumUsed: false, driverFare: 800, feeBeforeRounding: 64, accessFee: 70, total: 870 },
  { km: 9, distanceCharge: 900, minimumUsed: false, driverFare: 900, feeBeforeRounding: 72, accessFee: 80, total: 980 },
  { km: 10, distanceCharge: 1000, minimumUsed: false, driverFare: 1000, feeBeforeRounding: 80, accessFee: 80, total: 1080 },
  { km: 11, distanceCharge: 1100, minimumUsed: false, driverFare: 1100, feeBeforeRounding: 88, accessFee: 90, total: 1190 },
  { km: 12, distanceCharge: 1200, minimumUsed: false, driverFare: 1200, feeBeforeRounding: 96, accessFee: 100, total: 1300 },
  { km: 13, distanceCharge: 1300, minimumUsed: false, driverFare: 1300, feeBeforeRounding: 104, accessFee: 110, total: 1410 },
  { km: 14, distanceCharge: 1400, minimumUsed: false, driverFare: 1400, feeBeforeRounding: 112, accessFee: 120, total: 1520 },
  { km: 15, distanceCharge: 1500, minimumUsed: false, driverFare: 1500, feeBeforeRounding: 120, accessFee: 120, total: 1620 },
  { km: 16, distanceCharge: 1600, minimumUsed: false, driverFare: 1600, feeBeforeRounding: 128, accessFee: 130, total: 1730 },
  { km: 17, distanceCharge: 1700, minimumUsed: false, driverFare: 1700, feeBeforeRounding: 136, accessFee: 140, total: 1840 },
  { km: 18, distanceCharge: 1800, minimumUsed: false, driverFare: 1800, feeBeforeRounding: 144, accessFee: 150, total: 1950 },
  { km: 19, distanceCharge: 1900, minimumUsed: false, driverFare: 1900, feeBeforeRounding: 152, accessFee: 160, total: 2060 },
  { km: 20, distanceCharge: 2000, minimumUsed: false, driverFare: 2000, feeBeforeRounding: 160, accessFee: 160, total: 2160 },
  { km: 25, distanceCharge: 2500, minimumUsed: false, driverFare: 2500, feeBeforeRounding: 200, accessFee: 200, total: 2700 },
  { km: 30, distanceCharge: 3000, minimumUsed: false, driverFare: 3000, feeBeforeRounding: 240, accessFee: 240, total: 3240 },
] as const;

describe("City Ride pricing engine", () => {
  it("uses the draft pilot parameters from the spreadsheet", () => {
    expect(DRAFT_CITY_RIDE_PILOT).toEqual({
      perKmRateMinor: 10_000,
      minimumDriverFareMinor: 25_000,
      accessFeeBps: 800,
      minimumAccessFeeMinor: 5_000,
      roundingIncrementMinor: 1_000,
    });
  });

  it.each(FARE_TABLE)(
    "matches the Fare Table at $km km: driver $driverFare, access fee $accessFee, total $total",
    (row) => {
      const quote = calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, row.km);
      expect(quote.distanceChargeMinor).toBe(row.distanceCharge * KSH);
      expect(quote.minimumApplied).toBe(row.minimumUsed);
      expect(quote.driverFareMinor).toBe(row.driverFare * KSH);
      expect(quote.accessFeeBeforeRoundingMinor).toBe(row.feeBeforeRounding * KSH);
      expect(quote.accessFeeMinor).toBe(row.accessFee * KSH);
      expect(quote.totalMinor).toBe(row.total * KSH);
    },
  );

  it("matches the three named anchors in the directive", () => {
    expect(calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, 1).totalMinor).toBe(300 * KSH);
    expect(calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, 7).totalMinor).toBe(760 * KSH);
    expect(calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, 10).totalMinor).toBe(1_080 * KSH);
  });

  it("always adds the access fee on top and never deducts it from the driver", () => {
    for (const row of FARE_TABLE) {
      const quote = calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, row.km);
      expect(quote.driverFareMinor).toBe(Math.max(
        DRAFT_CITY_RIDE_PILOT.minimumDriverFareMinor,
        quote.distanceChargeMinor,
      ));
      expect(quote.totalMinor).toBe(quote.driverFareMinor + quote.accessFeeMinor);
      expect(quote.totalMinor).toBeGreaterThan(quote.driverFareMinor);
      expect(quote.accessFeeMinor).toBeGreaterThanOrEqual(DRAFT_CITY_RIDE_PILOT.minimumAccessFeeMinor);
    }
    // 7 km: the driver still receives KSh 700, not KSh 640.
    expect(calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, 7).driverFareMinor).toBe(70_000);
  });

  it("treats rounding increment 0 as no rounding", () => {
    const noRounding = { ...DRAFT_CITY_RIDE_PILOT, roundingIncrementMinor: 0 };
    const seven = calculateCityRideFareKm(noRounding, 7);
    expect(seven.accessFeeBeforeRoundingMinor).toBe(5_600);
    expect(seven.accessFeeRoundedUpMinor).toBe(5_600);
    expect(seven.accessFeeMinor).toBe(5_600);
    expect(seven.totalMinor).toBe(75_600);
    // Minimum fee still applies below KSh 50.
    expect(calculateCityRideFareKm(noRounding, 3).accessFeeMinor).toBe(5_000);
  });

  it("keeps exact decimal arithmetic for fractional kilometres", () => {
    const half = calculateCityRideFare(DRAFT_CITY_RIDE_PILOT, 7_500);
    expect(half.distanceChargeMinor).toBe(75_000);
    expect(half.driverFareMinor).toBe(75_000);
    expect(half.accessFeeBeforeRoundingMinor).toBe(6_000);
    expect(half.accessFeeMinor).toBe(6_000);
    expect(half.totalMinor).toBe(81_000);

    // 7.35 km → KSh 735 driver fare × 8% = KSh 58.80 → rounded up to KSh 60.
    const decimal = calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, "7.35");
    expect(decimal.driverFareMinor).toBe(73_500);
    expect(decimal.accessFeeBeforeRoundingMinor).toBe(5_880);
    expect(decimal.accessFeeMinor).toBe(6_000);
    expect(decimal.totalMinor).toBe(79_500);

    // Sub-shilling percentages round up at the minor-unit boundary, never float.
    const odd = calculateCityRideFare(
      { ...DRAFT_CITY_RIDE_PILOT, accessFeeBps: 333, roundingIncrementMinor: 0 },
      21_000,
    );
    expect(odd.driverFareMinor).toBe(210_000);
    expect(odd.accessFeeBeforeRoundingMinor).toBe(6_993); // 210000 × 333 / 10000 = 6993 exact
    expect(odd.totalMinor).toBe(216_993);

    expect(parseDistanceKmToMeters("7")).toBe(7_000);
    expect(parseDistanceKmToMeters(7.25)).toBe(7_250);
    expect(parseDistanceKmToMeters("0.001")).toBe(1);
  });

  it("applies the minimum driver fare to short distances", () => {
    const short = calculateCityRideFare(DRAFT_CITY_RIDE_PILOT, 500);
    expect(short.distanceChargeMinor).toBe(5_000);
    expect(short.minimumApplied).toBe(true);
    expect(short.driverFareMinor).toBe(25_000);
    expect(short.accessFeeBeforeRoundingMinor).toBe(2_000);
    expect(short.minimumAccessFeeApplied).toBe(true);
    expect(short.accessFeeMinor).toBe(5_000);
    expect(short.totalMinor).toBe(30_000);
  });

  it("shows the 100 seven-kilometre ride illustration without confusing fees and profit", () => {
    const seven = calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, 7);
    const batch = summariseCityRideBatch(seven, 100);
    expect(batch.collectedMinor).toBe(7_600_000);
    expect(batch.driverPayableMinor).toBe(7_000_000);
    expect(batch.grossAccessFeeRevenueMinor).toBe(600_000);
    expect(formatKshMinor(batch.collectedMinor)).toBe("KSh 76,000");
    expect(formatKshMinor(batch.driverPayableMinor)).toBe("KSh 70,000");
    expect(formatKshMinor(batch.grossAccessFeeRevenueMinor)).toBe("KSh 6,000");
    expect(batch.collectedMinor).toBe(batch.driverPayableMinor + batch.grossAccessFeeRevenueMinor);
  });

  it("rejects invalid tariffs, distances and stored JSON", () => {
    expect(() => validateCityRideTariff({ ...DRAFT_CITY_RIDE_PILOT, perKmRateMinor: -1 })).toThrow(RangeError);
    expect(() => validateCityRideTariff({ ...DRAFT_CITY_RIDE_PILOT, accessFeeBps: 10_001 })).toThrow(RangeError);
    expect(() => validateCityRideTariff({ ...DRAFT_CITY_RIDE_PILOT, roundingIncrementMinor: 1.5 })).toThrow(RangeError);
    expect(() => validateCityRideTariff("bad")).toThrow(RangeError);
    expect(() => parseCityRideTariff("not json")).toThrow(RangeError);
    expect(() => calculateCityRideFare(DRAFT_CITY_RIDE_PILOT, 0)).toThrow(RangeError);
    expect(() => calculateCityRideFare(DRAFT_CITY_RIDE_PILOT, 1.5)).toThrow(RangeError);
    expect(() => calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, "-3")).toThrow(RangeError);
    expect(() => calculateCityRideFareKm(DRAFT_CITY_RIDE_PILOT, "7.1234")).toThrow(RangeError);
  });

  it("keeps the tariff JSON round-trip exact", () => {
    const json = JSON.stringify(DRAFT_CITY_RIDE_PILOT);
    expect(parseCityRideTariff(json)).toEqual(DRAFT_CITY_RIDE_PILOT);
  });
});
