import { describe, expect, it } from "vitest";
import { AIRPORT_SERVICES, CITY_SERVICES, RIDE_SERVICES, SGR_SERVICES, isRideService } from "@/lib/ride-service";

describe("driver service selection preserves every supported combination", () => {
  it.each([
    ["sgr", true, false, false],
    ["airport", false, true, false],
    ["both", true, true, false],
    ["city", false, false, true],
    ["sgr_city", true, false, true],
    ["airport_city", false, true, true],
    ["all", true, true, true],
  ] as const)("%s filters SGR, Airport and City Ride correctly", (value, sgr, airport, city) => {
    expect(isRideService(value)).toBe(true);
    expect(SGR_SERVICES.includes(value)).toBe(sgr);
    expect(AIRPORT_SERVICES.includes(value)).toBe(airport);
    expect(CITY_SERVICES.includes(value)).toBe(city);
  });
  it("rejects empty and unknown service values", () => {
    expect(RIDE_SERVICES).toHaveLength(7);
    for (const value of ["", "delivery", [], null, undefined]) expect(isRideService(value)).toBe(false);
  });
});
