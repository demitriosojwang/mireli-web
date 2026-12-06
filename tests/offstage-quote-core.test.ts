import { describe, expect, it } from "vitest";
import {
  hasCompleteOffstageStageLocations,
  hasQuotableOffstageStages,
  distanceToRouteMeters,
  isOnOffstageRoute,
  isMombasaCoastLocation,
  nearestConfiguredStage,
  nearestOffstageStage,
  type OffstageStage,
} from "@/lib/offstage-quote-core";

const stage = (overrides: Partial<OffstageStage> = {}): OffstageStage => ({
  id: "stage-1",
  routeId: "route-1",
  name: "Mombasa stage",
  order: 1,
  lat: -4.05,
  lng: 39.65,
  fare: 400,
  homeSurcharge: 0,
  ...overrides,
});

describe("off-stage quote geospatial checks", () => {
  it("accepts locations within the configured Mombasa coast service bounds", () => {
    expect(isMombasaCoastLocation({ latitude: -4.05, longitude: 39.65 })).toBe(true);
    expect(isMombasaCoastLocation({ latitude: -5, longitude: 39.65 })).toBe(false);
  });

  it("requires every customer stage to have a named, in-bounds location and positive fare", () => {
    expect(hasCompleteOffstageStageLocations([stage()])).toBe(true);
    expect(hasCompleteOffstageStageLocations([stage({ lat: Number.NaN })])).toBe(false);
    expect(hasCompleteOffstageStageLocations([stage({ lng: 0 })])).toBe(false);
    expect(hasCompleteOffstageStageLocations([stage({ fare: 0 })])).toBe(false);
    expect(hasCompleteOffstageStageLocations([stage({ order: 0 })])).toBe(false);
  });

  it("quotes a desired location when at least one customer stage is mapped", () => {
    const mapped = stage({ id: "stage-mapped" });
    const unmapped = stage({ id: "stage-unmapped", lat: 0, lng: 0 });

    expect(hasQuotableOffstageStages([mapped, unmapped])).toBe(true);
    expect(hasQuotableOffstageStages([unmapped])).toBe(false);
    expect(hasCompleteOffstageStageLocations([mapped, unmapped])).toBe(false);
  });

  it("selects the geographically nearest approved customer stage", () => {
    const nearer = stage({ id: "stage-near", name: "Near", lng: 39.70 });
    const farther = stage({ id: "stage-far", name: "Far", lng: 39.55 });

    expect(nearestOffstageStage([farther, nearer], { latitude: -4.05, longitude: 39.695 })).toEqual(nearer);
  });

  it("fails closed for out-of-area addresses or incomplete stage catalogues", () => {
    expect(nearestOffstageStage([stage()], { latitude: -5, longitude: 39.65 })).toBeNull();
    expect(nearestOffstageStage([stage({ lat: 0, lng: 0 })], { latitude: -4.05, longitude: 39.65 })).toBeNull();
  });

  it("matches any valid charter destination pin to its nearest configured stage", () => {
    const nearer = stage({ id: "stage-near", lng: 39.70 });
    const farther = stage({ id: "stage-far", lng: 39.55 });
    const incomplete = stage({ id: "stage-incomplete", lat: 0, lng: 0 });

    expect(nearestConfiguredStage([farther, nearer], { latitude: -5, longitude: 39.695 })).toEqual(nearer);
    expect(nearestConfiguredStage([nearer, incomplete], { latitude: -5, longitude: 39.695 })).toEqual(nearer);
    expect(nearestConfiguredStage([nearer], { latitude: -95, longitude: 39.695 })).toBeNull();
  });

  it("accepts shared hail pins only within the selected route corridor", () => {
    const road: [number, number][] = [[39.65, -4.05], [39.70, -4.05], [39.75, -4.05]];

    expect(isOnOffstageRoute({ latitude: -4.05, longitude: 39.70 }, road)).toBe(true);
    expect(distanceToRouteMeters({ latitude: -4.047, longitude: 39.70 }, road)).toBeLessThan(500);
    expect(isOnOffstageRoute({ latitude: -4.06, longitude: 39.70 }, road)).toBe(false);
    expect(isOnOffstageRoute({ latitude: -4.05, longitude: 39.70 }, [[0, 0]])).toBe(false);
  });
});
