import { describe, expect, it } from "vitest";
import {
  OFFSTAGE_FALLBACK_NOTE,
  OFFSTAGE_LONG_DETOUR_METERS,
  OFFSTAGE_MAX_ROAD_DISTANCE_METERS,
  distanceKm,
  nearestStageAlongRoute,
  offstageDistanceWarnings,
  routeOffsetMeters,
  type OffstageStage,
} from "@/lib/offstage-quote-core";
import { calculateSharedOffstageFare } from "@/lib/pricing";

const stage = (overrides: Partial<OffstageStage> = {}): OffstageStage => ({
  id: "stage-1",
  routeId: "route-1",
  name: "Mombasa stage",
  order: 1,
  lat: -4.05,
  lng: 39.65,
  fare: 430,
  homeSurcharge: 0,
  ...overrides,
});

describe("route-aware stage selection", () => {
  // A hairpin: east along -4.05, south, then back west along -4.06.
  const hairpin: [number, number][] = [
    [39.60, -4.05],
    [39.80, -4.05],
    [39.80, -4.06],
    [39.60, -4.06],
  ];
  const pin = { latitude: -4.06, longitude: 39.70 };

  it("measures progress along the polyline", () => {
    const start = routeOffsetMeters({ latitude: -4.05, longitude: 39.60 }, hairpin);
    const corner = routeOffsetMeters({ latitude: -4.05, longitude: 39.70 }, hairpin);
    expect(start).toBeCloseTo(0, 0);
    expect(corner).toBeGreaterThan(10_000);
    expect(corner).toBeLessThan(12_000);
    expect(routeOffsetMeters(pin, hairpin)).toBeGreaterThan(corner!);
  });

  it("prices from the stage nearest along the route, not the straight line", () => {
    const outbound = stage({ id: "outbound", name: "Outbound stage", lat: -4.05, lng: 39.70 });
    const returning = stage({ id: "returning", name: "Return stage", lat: -4.06, lng: 39.60 });

    expect(nearestStageAlongRoute([outbound, returning], pin, hairpin)?.id).toBe("returning");
  });

  it("falls back to straight-line proximity without usable geometry", () => {
    const near = stage({ id: "near", lng: 39.70 });
    const far = stage({ id: "far", lng: 39.60 });

    expect(nearestStageAlongRoute([far, near], pin, [])?.id).toBe("near");
    expect(nearestStageAlongRoute([near], pin, [[0, 0]])?.id).toBe("near");
  });

  it("returns null when no customer stage can be priced", () => {
    expect(nearestStageAlongRoute([stage({ fare: 0 })], pin, hairpin)).toBeNull();
    expect(nearestStageAlongRoute([stage({ lat: 0, lng: 0 })], pin, hairpin)).toBeNull();
  });
});

describe("off-stage distance limits", () => {
  it("formats kilometres to one decimal", () => {
    expect(distanceKm(2400)).toBe("2.4");
    expect(distanceKm(0)).toBe("0.0");
  });

  it("stays silent for an ordinary detour", () => {
    expect(offstageDistanceWarnings(2400)).toEqual([]);
    expect(offstageDistanceWarnings(0)).toEqual([]);
  });

  it("warns about a long detour that still fits the shared-hail cap", () => {
    const warnings = offstageDistanceWarnings(OFFSTAGE_LONG_DETOUR_METERS + 1500);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/long detour/i);
    expect(warnings[0]).toContain("9.5 km");
  });

  it("prices a timed-out distance call at the stage fare with no surcharge", () => {
    expect(OFFSTAGE_FALLBACK_NOTE).toMatch(/stage fare/i);
    expect(OFFSTAGE_FALLBACK_NOTE).toMatch(/no distance surcharge/i);
    // A KSh 430 stage plus the KSh 50 fee; zero distance adds nothing.
    expect(calculateSharedOffstageFare(430, 0, 1, 50).totalAmount).toBe(480);
    expect(calculateSharedOffstageFare(430, 0, 2, 50).totalAmount).toBe(960);
  });

  it("explains addresses beyond the shared-hail limit", () => {
    const warnings = offstageDistanceWarnings(OFFSTAGE_MAX_ROAD_DISTANCE_METERS + 900);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/stops at 20\.0 km/);
  });
});
