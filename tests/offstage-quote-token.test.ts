import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OFFSTAGE_QUOTE_TTL_SECONDS, signOffstageQuote, verifyOffstageQuote } from "@/lib/offstage-quote-token";

const claims = {
  routeId: "route-1",
  tripId: "trip-1",
  direction: "FROM_TERMINUS" as const,
  journeyStageId: "stage-journey",
  nearestStageId: "stage-nearest",
  latitude: -4.05,
  longitude: 39.7,
  distanceMeters: 2400,
};

const originalSecret = process.env.SESSION_SECRET;

beforeEach(() => {
  process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
});

afterEach(() => {
  if (originalSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSecret;
});

describe("off-stage quote tokens", () => {
  it("round-trips the trusted quote details", () => {
    const token = signOffstageQuote(claims);
    expect(verifyOffstageQuote(token)).toMatchObject({ ...claims, v: 1 });
  });

  it("expires after the quote window", () => {
    const now = Date.now();
    const token = signOffstageQuote(claims);
    expect(verifyOffstageQuote(token, now + 60_000)).not.toBeNull();
    expect(verifyOffstageQuote(token, now + (OFFSTAGE_QUOTE_TTL_SECONDS + 5) * 1000)).toBeNull();
  });

  it("accepts a zero distance from the stage-fare fallback", () => {
    const token = signOffstageQuote({ ...claims, distanceMeters: 0 });
    expect(verifyOffstageQuote(token)?.distanceMeters).toBe(0);
  });

  it("rejects edited payloads", () => {
    const token = signOffstageQuote(claims);
    const [payload, signature] = token.split(".");
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const forged = Buffer.from(JSON.stringify({ ...decoded, distanceMeters: 1 }), "utf8").toString("base64url");
    expect(verifyOffstageQuote(`${forged}.${signature}`)).toBeNull();
  });

  it("rejects tokens signed with another secret", () => {
    const token = signOffstageQuote(claims);
    process.env.SESSION_SECRET = "a-different-session-secret-long-enough";
    expect(verifyOffstageQuote(token)).toBeNull();
  });

  it("rejects malformed tokens", () => {
    expect(verifyOffstageQuote("")).toBeNull();
    expect(verifyOffstageQuote("not-a-token")).toBeNull();
    expect(verifyOffstageQuote("a.b.c")).toBeNull();
  });
});
