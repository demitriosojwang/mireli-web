import { describe, expect, it } from "vitest";
import { calculateCharterFare, calculateCharterPlatformShare, calculateStageCharterDriverFare, CHARTER_PER_SEAT_AMOUNT } from "@/lib/charter-pricing";
import { calculateSettlement } from "@/lib/payout-settlement";
import { calculateSharedOffstageFare } from "@/lib/pricing";
import { calculateIncludedVat } from "@/lib/charter-vat";

/**
 * End-to-end charter money math, per the Mireli terms:
 * a custom-address charter uses the premium uplift and commission, while an
 * approved-stage charter charges the per-seat fee and withholds VAT from the
 * driver fare. These tests pin the exact arithmetic the ledger records.
 */
describe("charter fare to settlement, end to end", () => {
  const TEN_PERCENT_BPS = 1000;

  it("prices a premium-address charter with the configured per-seat uplift", () => {
    expect(calculateCharterFare(4, 400)).toBe(2000);
  });

  it("adds exactly KSh 100 per seat on top of the stage fare", () => {
    for (const capacity of [1, 2, 3, 4, 6, 7, 8, 14]) {
      const fare = calculateCharterFare(capacity, 400);
      expect(fare).toBe(capacity * 400 + capacity * CHARTER_PER_SEAT_AMOUNT);
      expect(fare - capacity * 400).toBe(capacity * CHARTER_PER_SEAT_AMOUNT);
    }
  });

  it("withholds VAT and the per-seat fee from an approved-stage charter without a 10% commission", () => {
    const driverFare = calculateStageCharterDriverFare(4, 430);
    const platformFee = 4 * 50;
    const vat = calculateIncludedVat(driverFare);
    const passengerTotal = driverFare + platformFee;
    const settlement = calculateSettlement(passengerTotal, 0, platformFee, TEN_PERCENT_BPS, false, vat);

    expect(driverFare).toBe(1720);
    expect(vat).toBe(237);
    expect(passengerTotal).toBe(1920);
    expect(settlement).toEqual({
      gross: 1683,
      surcharge: 0,
      platformFee: 200,
      commission: 0,
      net: 1483,
    });
  });

  it("keeps the driver's stage-fare earnings whole after the 10% platform share", () => {
    // 4-seater chartered at stage fare 400: total 2000, platform share 200.
    const total = calculateCharterFare(4, 400);
    const share = calculateCharterPlatformShare(total, TEN_PERCENT_BPS);
    expect(share).toBe(200);
    // Settlement: the embedded KSh 50 fee line is recorded separately and
    // deducted from the share, so the passenger is never charged it twice.
    const settlement = calculateSettlement(total, 0, 50, TEN_PERCENT_BPS, true);
    expect(settlement.gross).toBe(2000);
    expect(settlement.commission).toBe(150); // 200 share - 50 embedded fee
    expect(settlement.platformFee).toBe(50);
    expect(settlement.net).toBe(1800); // driver receives stage fares: 4 x 400 + 200 charter uplift - fee
    expect(settlement.commission + settlement.platformFee + settlement.net).toBe(settlement.gross);
  });

  it("splits a 7-seater charter without losing a shilling", () => {
    const total = calculateCharterFare(7, 500); // 7 x 600 = 4200
    const settlement = calculateSettlement(total, 0, 50, TEN_PERCENT_BPS, true);
    expect(settlement.gross).toBe(4200);
    expect(settlement.commission).toBe(370); // 420 - 50
    expect(settlement.net).toBe(3780);
    expect(settlement.commission + settlement.platformFee + settlement.net).toBe(settlement.gross);
  });

  it("never lets the commission go negative on a minimum fare", () => {
    // Stage fare 0: total 400 (4 seats x 100 uplift). Share 40 < fee 50 -> rejected upstream.
    const total = calculateCharterFare(4, 0);
    expect(() => calculateSettlement(total, 0, 50, TEN_PERCENT_BPS, true)).toThrow();
  });

  it("rejects a charter fare too low to carry the embedded fee", () => {
    // 1 seat, stage fare 0: total 100, share 10 < fee 50.
    expect(() => calculateSettlement(calculateCharterFare(1, 0), 0, 50, TEN_PERCENT_BPS, true)).toThrow();
  });

  it("does not apply charter share logic to hailed bookings", () => {
    // Hailed: 900 total (2 seats x (400 + 50 fee)), no commission, driver gets the rest.
    const settlement = calculateSettlement(900, 0, 100, TEN_PERCENT_BPS, false);
    expect(settlement.commission).toBe(0);
    expect(settlement.net).toBe(800);
  });

  it("pays the entire off-stage surcharge to the driver and retains only the KSh 50 seat fee", () => {
    const quote = calculateSharedOffstageFare(400, 6_000, 1);
    const settlement = calculateSettlement(
      quote.totalAmount,
      quote.totalSurcharge,
      quote.platformFeeAmount,
      TEN_PERCENT_BPS,
      false,
    );

    expect(quote.totalAmount).toBe(600);
    expect(settlement).toEqual({
      gross: 600,
      surcharge: 150,
      platformFee: 50,
      commission: 0,
      net: 550,
    });
    expect(settlement.net + settlement.platformFee).toBe(settlement.gross);
  });

  it("scales off-stage driver payout and Mireli fee by the booked seat count", () => {
    const quote = calculateSharedOffstageFare(400, 6_000, 3);
    const settlement = calculateSettlement(
      quote.totalAmount,
      quote.totalSurcharge,
      quote.platformFeeAmount,
      TEN_PERCENT_BPS,
      false,
    );

    expect(quote.totalAmount).toBe(1_800);
    expect(settlement.surcharge).toBe(450);
    expect(settlement.platformFee).toBe(150);
    expect(settlement.net).toBe(1_650);
  });
});
