import { describe, expect, it } from "vitest";
import { AIRPORT_DESTINATIONS, getAirportByCode } from "@/lib/airport-catalogue";
import { isTransferPin } from "@/lib/airport-transfer-pins";

describe("Kenyan airport catalogue", () => {
  it("covers airports across Kenya, not only the coast", () => {
    const codes = AIRPORT_DESTINATIONS.map((airport) => airport.code);
    for (const code of ["MBA", "UKA", "MYD", "LAU", "VPG", "NBO", "WIL", "KIS", "EDL"]) {
      expect(codes).toContain(code);
    }
    expect(getAirportByCode("nbo")?.area).toBe("Nairobi");
    expect(getAirportByCode("KIS")?.name).toContain("Kisumu");
    expect(getAirportByCode("EDL")?.name).toContain("Eldoret");
    expect(getAirportByCode("XXX")).toBeNull();
  });

  it("accepts transfer pins anywhere in Kenya and rejects pins abroad", () => {
    expect(isTransferPin({ lat: -1.3192, lng: 36.9278 })).toBe(true); // JKIA
    expect(isTransferPin({ lat: 0.4045, lng: 35.2383 })).toBe(true); // Eldoret
    expect(isTransferPin({ lat: 0.3476, lng: 32.5825 })).toBe(false); // Kampala
    expect(isTransferPin({ lat: 51.5, lng: -0.12 })).toBe(false); // London
  });
});
