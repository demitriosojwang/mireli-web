import { describe, expect, it } from "vitest";
import { KENYA_BOUNDS, KENYA_MAP_CENTRE, isKenyaCoordinate, isKenyaLocation } from "@/lib/kenya";

describe("Kenya service bounds (Mireli is open countrywide)", () => {
  it("accepts towns across Kenya", () => {
    expect(isKenyaCoordinate(-1.2864, 36.8172)).toBe(true); // Nairobi
    expect(isKenyaCoordinate(-4.0547, 39.6636)).toBe(true); // Mombasa
    expect(isKenyaCoordinate(-0.0917, 34.768)).toBe(true); // Kisumu
    expect(isKenyaCoordinate(0.5143, 35.2698)).toBe(true); // Eldoret
    expect(isKenyaCoordinate(-0.4536, 39.6461)).toBe(true); // Garissa
    expect(isKenyaCoordinate(3.1167, 35.5973)).toBe(true); // Lodwar
    expect(isKenyaCoordinate(-4.55, 39.05)).toBe(true); // Lunga Lunga border
    expect(isKenyaCoordinate(0.05, 34.0)).toBe(true); // Busia border
  });

  it("rejects places outside Kenya", () => {
    expect(isKenyaCoordinate(0.3476, 32.5825)).toBe(false); // Kampala
    expect(isKenyaCoordinate(-6.7924, 39.2083)).toBe(false); // Dar es Salaam
    expect(isKenyaCoordinate(9.145, 40.4897)).toBe(false); // Addis Ababa
    expect(isKenyaCoordinate(51.5074, -0.1278)).toBe(false); // London
    expect(isKenyaCoordinate(Number.NaN, 36.82)).toBe(false);
    expect(isKenyaCoordinate("1" as unknown as number, 36.82)).toBe(false);
  });

  it("validates coordinate objects and keeps the map centre inside the bounds", () => {
    expect(isKenyaLocation({ latitude: -1.2864, longitude: 36.8172 })).toBe(true);
    expect(isKenyaLocation({ latitude: 0.3476, longitude: 32.5825 })).toBe(false);
    expect(isKenyaLocation({ latitude: 36.8172 })).toBe(false);
    expect(isKenyaLocation(null)).toBe(false);
    expect(isKenyaCoordinate(KENYA_MAP_CENTRE.latitude, KENYA_MAP_CENTRE.longitude)).toBe(true);
    expect(KENYA_BOUNDS.maxLatitude).toBeGreaterThan(KENYA_BOUNDS.minLatitude);
  });
});
