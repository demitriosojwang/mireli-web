import { describe, expect, it } from "vitest";
import { calculateCityRideFare, DRAFT_CITY_RIDE_PILOT } from "@/lib/city-ride-pricing";
import { DEMO_KENYA_PLACES, demoPlaceSearch, demoRoadRoute } from "@/lib/ride-map-demo";

describe("local preview map demo (never used in production)", () => {
  it("finds places across Kenya by name or detail, case-insensitively", () => {
    expect(demoPlaceSearch("nyali").map((place) => place.name)).toContain("Nyali Centre");
    expect(demoPlaceSearch("AIRPORT").map((place) => place.name)).toContain("Moi International Airport");
    expect(demoPlaceSearch("nairobi").map((place) => place.name)).toContain("Nairobi CBD");
    expect(demoPlaceSearch("kisumu").map((place) => place.name)).toContain("Kisumu CBD");
    expect(demoPlaceSearch("eldoret").map((place) => place.name)).toContain("Eldoret Town");
    expect(demoPlaceSearch("   ")).toEqual([]);
  });

  it("returns no match for places outside Kenya", () => {
    expect(demoPlaceSearch("kampala")).toEqual([]);
  });

  it("estimates the 7 km Mombasa CBD to Nyali Centre route used for fare checks", () => {
    const cbd = DEMO_KENYA_PLACES.find((place) => place.id === "demo-cbd");
    const nyali = DEMO_KENYA_PLACES.find((place) => place.id === "demo-nyali");
    expect(cbd).toBeDefined();
    expect(nyali).toBeDefined();
    const route = demoRoadRoute(cbd!, nyali!);
    expect(route.distanceMeters).toBe(7000);
    expect(route.durationSeconds).toBeGreaterThan(0);
    expect(route.points).toHaveLength(2);

    // 7 km on the pilot tariff = driver KSh 700 + access fee KSh 60 = KSh 760.
    const fare = calculateCityRideFare(DRAFT_CITY_RIDE_PILOT, route.distanceMeters);
    expect(fare.driverFareMinor).toBe(70_000);
    expect(fare.accessFeeMinor).toBe(6_000);
    expect(fare.totalMinor).toBe(76_000);
  });

  it("returns a zero distance when origin and destination are the same place", () => {
    const place = DEMO_KENYA_PLACES[0];
    expect(demoRoadRoute(place, place).distanceMeters).toBe(0);
  });
});
