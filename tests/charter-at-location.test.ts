import { describe, expect, it } from "vitest";
import { calculateCharterAccessFee, calculateCharterAtLocationFare } from "@/lib/charter-pricing";
import { getPassengerStageFarePerSeat } from "@/lib/vehicle-fares";

/**
 * The owner's pricing sheet (section 5): a private charter at a desired
 * location charges the stage fare plus KSh 100 and KSh 25 per extra kilometre
 * for every seat, adds Mireli's 7% access fee, and withholds 16% VAT from the
 * driver's side of the passenger total.
 */
describe("private charter at a desired location", () => {
  it("prices a 10-seat van with a 10 km detour exactly as the sheet does", () => {
    const perSeat = getPassengerStageFarePerSeat({
      stageName: "Nyali Centre",
      cabType: "Van",
      capacity: 10,
      fallbackFare: 430,
      configuredPerSeatFee: 50,
    });
    expect(perSeat).toBe(430);

    const quote = calculateCharterAtLocationFare({
      capacity: 10,
      stageFare: perSeat!,
      distanceMeters: 10_000,
    });

    expect(quote.ratePerSeat).toBe(780); // (430 + 100) + 25 × 10
    expect(quote.baseFare).toBe(7_800);
    expect(quote.accessFeeAmount).toBe(546); // 7% of 7,800
    expect(quote.totalAmount).toBe(8_346);
    expect(quote.vatMinor).toBe(133_536); // 16% of 8,346
    expect(quote.driverPayoutAmount).toBe(6_464.64); // 8,346 − 1,335.36 − 546
    expect(quote.accessFeeAmount + quote.vatMinor / 100 + quote.driverPayoutAmount).toBe(quote.totalAmount);
  });

  it("prices a 4-seater with a 7 km detour from the written example", () => {
    const perSeat = getPassengerStageFarePerSeat({
      stageName: "Nyali Centre",
      cabType: "Car",
      capacity: 4,
      fallbackFare: 430,
      configuredPerSeatFee: 50,
    });
    expect(perSeat).toBe(480);

    const quote = calculateCharterAtLocationFare({
      capacity: 4,
      stageFare: perSeat!,
      distanceMeters: 7_000,
    });

    expect(quote.ratePerSeat).toBe(755); // (480 + 100) + 25 × 7
    expect(quote.baseFare).toBe(3_020);
    expect(quote.accessFeeAmount).toBe(211); // 7% of 3,020 (sheet: 211.40)
    expect(quote.totalAmount).toBe(3_231);
    // The sheet's last row stops at "after VAT" (2,714.38) without deducting
    // its own 7% fee; the consistent rule from every other section, and its own
    // 10-seat example, is driver = total − VAT − fee.
    expect(quote.driverPayoutAmount).toBe(2_503.04);
  });

  it("charges six-seaters the same KSh 430 per-seat stage price as 10 and 11-seaters", () => {
    for (const capacity of [6, 10, 11]) {
      const perSeat = getPassengerStageFarePerSeat({
        stageName: "Nyali Centre",
        cabType: "Van",
        capacity,
        fallbackFare: 430,
        configuredPerSeatFee: 50,
      });
      expect(perSeat).toBe(430);
    }
  });

  it("scales the 7% access fee with the base fare", () => {
    expect(calculateCharterAccessFee(0)).toBe(0);
    expect(calculateCharterAccessFee(3_020)).toBe(211);
    expect(calculateCharterAccessFee(7_800)).toBe(546);
    expect(() => calculateCharterAccessFee(-1)).toThrow();
  });
});
