import { describe, expect, it } from "vitest";
import { DriverError } from "@/lib/driver/errors";
import {
  SHUTTLE_MAX_DAYS_AHEAD,
  SHUTTLE_MIN_LEAD_MINUTES,
  isShuttleRoute,
  parseShuttleDeparture,
} from "@/lib/shuttle/departures";

const now = new Date("2026-12-31T09:00:00.000Z");

describe("Mireli Shuttle departures", () => {
  it("recognises a shuttle route by its service kind", () => {
    expect(isShuttleRoute("shuttle")).toBe(true);
    expect(isShuttleRoute("sgr_feeder")).toBe(false);
    expect(isShuttleRoute(null)).toBe(false);
  });

  it("accepts a departure inside the lead window and horizon", () => {
    const when = new Date(now.getTime() + (SHUTTLE_MIN_LEAD_MINUTES + 5) * 60_000);
    expect(parseShuttleDeparture(when.toISOString(), now).toISOString()).toBe(when.toISOString());
  });

  it("rejects a departure in the past or inside the minimum lead time", () => {
    expect(() => parseShuttleDeparture(new Date(now.getTime() - 60_000), now)).toThrow(DriverError);
    const tooSoon = new Date(now.getTime() + 5 * 60_000);
    try {
      parseShuttleDeparture(tooSoon.toISOString(), now);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "SHUTTLE_TOO_SOON" });
    }
  });

  it("rejects a departure beyond the booking horizon and an unparseable value", () => {
    const tooFar = new Date(now.getTime() + (SHUTTLE_MAX_DAYS_AHEAD + 1) * 24 * 60 * 60_000);
    try {
      parseShuttleDeparture(tooFar.toISOString(), now);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "SHUTTLE_TOO_FAR" });
    }
    expect(() => parseShuttleDeparture(undefined, now)).toThrow(DriverError);
    expect(() => parseShuttleDeparture("not-a-date", now)).toThrow(DriverError);
  });
});
