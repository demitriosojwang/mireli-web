import { describe, expect, it } from "vitest";
import { DriverError } from "@/lib/driver/errors";
import {
  RESERVE_MAX_DAYS_AHEAD,
  RESERVE_MIN_LEAD_MINUTES,
  parseReserveSchedule,
} from "@/lib/reserve/schedule";

const now = new Date("2026-12-31T09:00:00.000Z");

describe("Mireli Reserve schedule rules", () => {
  it("accepts a pickup time inside the lead window and horizon", () => {
    const when = new Date(now.getTime() + (RESERVE_MIN_LEAD_MINUTES + 1) * 60_000);
    const out = parseReserveSchedule(when.toISOString(), now);
    expect(out.scheduledFor.toISOString()).toBe(when.toISOString());
  });

  it("rejects a pickup in the past or inside the minimum lead time", () => {
    const past = new Date(now.getTime() - 60_000);
    expect(() => parseReserveSchedule(past.toISOString(), now)).toThrow(DriverError);
    const tooSoon = new Date(now.getTime() + 5 * 60_000);
    try {
      parseReserveSchedule(tooSoon.toISOString(), now);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "RESERVE_TOO_SOON" });
    }
  });

  it("rejects a pickup beyond the booking horizon", () => {
    const tooFar = new Date(now.getTime() + (RESERVE_MAX_DAYS_AHEAD + 1) * 24 * 60 * 60_000);
    try {
      parseReserveSchedule(tooFar.toISOString(), now);
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "RESERVE_TOO_FAR" });
    }
  });

  it("rejects a missing or unparseable pickup time", () => {
    expect(() => parseReserveSchedule(undefined, now)).toThrow(DriverError);
    expect(() => parseReserveSchedule("", now)).toThrow(DriverError);
    expect(() => parseReserveSchedule("not-a-date", now)).toThrow(DriverError);
  });
});
