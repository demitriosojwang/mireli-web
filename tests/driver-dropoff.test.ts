import { describe, expect, it } from "vitest";
import { dropoffNavigationUrl, dropoffSummary, driverSurchargeKeepMinor } from "@/lib/driver/dropoff";

describe("driver surcharge share", () => {
  it("keeps the surcharge net of VAT, matching the settlement gap", () => {
    // KSh 730 fare (KSh 116.80 VAT) with a KSh 250 detour surcharge: the
    // driver settles KSh 563.20 instead of KSh 353.20 — a KSh 210 difference.
    expect(driverSurchargeKeepMinor({ fareMinor: 73_000, vatMinor: 11_680, surchargeMinor: 25_000 })).toBe(21_000);
  });

  it("scales with the seats on the booking", () => {
    expect(driverSurchargeKeepMinor({ fareMinor: 146_000, vatMinor: 23_360, surchargeMinor: 50_000 })).toBe(42_000);
  });

  it("never invents money without a surcharge or a fare", () => {
    expect(driverSurchargeKeepMinor({ fareMinor: 48_000, vatMinor: 7_680, surchargeMinor: 0 })).toBe(0);
    expect(driverSurchargeKeepMinor({ fareMinor: 0, vatMinor: 0, surchargeMinor: 25_000 })).toBe(0);
    expect(driverSurchargeKeepMinor({ fareMinor: 73_000, vatMinor: 73_000, surchargeMinor: 25_000 })).toBe(0);
  });

  it("ignores malformed amounts", () => {
    expect(driverSurchargeKeepMinor({ fareMinor: 73_000, vatMinor: -1, surchargeMinor: 25_000 })).toBe(0);
    expect(driverSurchargeKeepMinor({ fareMinor: 73_000.5, vatMinor: 1, surchargeMinor: 25_000 })).toBe(0);
  });
});

describe("drop-off handoff", () => {
  it("builds a one-tap driving link for the pin", () => {
    expect(dropoffNavigationUrl({ latitude: -4.03, longitude: 39.7 }))
      .toBe("https://www.google.com/maps/dir/?api=1&destination=-4.03,39.7&travelmode=driving");
  });

  it("refuses to link an invalid pin", () => {
    expect(dropoffNavigationUrl(null)).toBeNull();
    expect(dropoffNavigationUrl({ latitude: Number.NaN, longitude: 39.7 })).toBeNull();
    expect(dropoffNavigationUrl({ latitude: -95, longitude: 39.7 })).toBeNull();
  });

  it("summarises the address, pin, handoff and earning line together", () => {
    const dropoff = dropoffSummary({
      address: "12 Links Road, Nyali",
      pin: { latitude: -4.03, longitude: 39.7 },
      stageName: "Home drop-off · Nyali Centre area",
      passengerName: "Amina",
      fareAmountMinor: 73_000,
      vatMinor: 11_680,
      surchargeMinor: 25_000,
    });

    expect(dropoff).toMatchObject({
      address: "12 Links Road, Nyali",
      pin: { latitude: -4.03, longitude: 39.7 },
      surchargeMinor: 25_000,
      surchargeKeepMinor: 21_000,
    });
    expect(dropoff?.navigationUrl).toContain("destination=-4.03,39.7");
    expect(dropoff?.surchargeLabel).toContain("KSh 210");
    expect(dropoff?.instructions).toBe("Drop Amina at 12 Links Road, Nyali — not at Nyali Centre.");
  });

  it("still gives the address when there is no pin", () => {
    const dropoff = dropoffSummary({
      address: "Nyali Estate",
      pin: null,
      stageName: "Nyali Centre",
      fareAmountMinor: 48_000,
      vatMinor: 7_680,
      surchargeMinor: 0,
    });

    expect(dropoff?.navigationUrl).toBeNull();
    expect(dropoff?.surchargeKeepMinor).toBe(0);
    expect(dropoff?.surchargeLabel).toMatch(/no detour surcharge/i);
    expect(dropoff?.instructions).toContain("Nyali Estate");
  });

  it("has nothing to show without an address", () => {
    expect(dropoffSummary({
      address: "   ",
      pin: { latitude: -4.03, longitude: 39.7 },
      stageName: "Nyali Centre",
      fareAmountMinor: 48_000,
      vatMinor: 7_680,
      surchargeMinor: 0,
    })).toBeNull();
  });
});
