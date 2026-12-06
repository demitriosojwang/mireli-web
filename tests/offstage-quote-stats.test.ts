import { describe, expect, it } from "vitest";
import { summarizeOffstageQuotes } from "@/lib/offstage-quote-stats";

const base = {
  windowDays: 7,
  since: new Date("2026-12-01T00:00:00.000Z"),
  generatedAt: new Date("2026-12-06T10:00:00.000Z"),
  ok: 0,
  failed: 0,
  degraded: 0,
  conversions: 0,
  degradedConversions: 0,
  failuresByCode: [],
};

describe("offstage quote funnel", () => {
  it("counts outcomes, orders failure codes by volume and shares them", () => {
    const funnel = summarizeOffstageQuotes({
      ...base,
      ok: 30,
      failed: 10,
      degraded: 3,
      conversions: 15,
      degradedConversions: 2,
      failuresByCode: [
        { code: "ADDRESS_NOT_FOUND", count: 2 },
        { code: "QUOTE_UNAVAILABLE", count: 6 },
        { code: "ADDRESS_TOO_FAR", count: 2 },
      ],
    });

    expect(funnel.quotes).toEqual({
      attempted: 40,
      ok: 30,
      failed: 10,
      degraded: 3,
      failureShare: 0.25,
      degradedShareOfOk: 0.1,
    });
    expect(funnel.failuresByCode.map((row) => row.code)).toEqual([
      "QUOTE_UNAVAILABLE",
      "ADDRESS_NOT_FOUND",
      "ADDRESS_TOO_FAR",
    ]);
    expect(funnel.failuresByCode[0]).toEqual({ code: "QUOTE_UNAVAILABLE", count: 6, share: 0.6 });
    expect(funnel.conversions).toEqual({ bookings: 15, degradedBookings: 2, conversionShare: 0.5 });
    expect(funnel.since).toBe("2026-12-01T00:00:00.000Z");
  });

  it("returns zero rates instead of dividing by zero", () => {
    const funnel = summarizeOffstageQuotes(base);

    expect(funnel.quotes).toEqual({
      attempted: 0,
      ok: 0,
      failed: 0,
      degraded: 0,
      failureShare: 0,
      degradedShareOfOk: 0,
    });
    expect(funnel.failuresByCode).toEqual([]);
    expect(funnel.conversions.conversionShare).toBe(0);
  });

  it("reads Postgres COUNT columns, which arrive as bigint or strings", () => {
    const funnel = summarizeOffstageQuotes({
      ...base,
      ok: BigInt(4) as unknown as number,
      failed: "2" as unknown as number,
      degraded: null as unknown as number,
      conversions: BigInt(1) as unknown as number,
      failuresByCode: [{ code: "FARE_UNAVAILABLE", count: BigInt(2) }],
    });

    expect(funnel.quotes.attempted).toBe(6);
    expect(funnel.quotes.degraded).toBe(0);
    expect(funnel.failuresByCode[0]).toEqual({ code: "FARE_UNAVAILABLE", count: 2, share: 1 });
  });

  it("never reports more degrades or fallback bookings than the totals they belong to", () => {
    const funnel = summarizeOffstageQuotes({
      ...base,
      ok: 2,
      degraded: 5,
      conversions: 1,
      degradedConversions: 4,
    });

    expect(funnel.quotes.degraded).toBe(2);
    expect(funnel.conversions.degradedBookings).toBe(1);
  });

  it("labels a missing code instead of losing the count", () => {
    const funnel = summarizeOffstageQuotes({
      ...base,
      failed: 3,
      failuresByCode: [{ code: "", count: 3 }],
    });

    expect(funnel.failuresByCode).toEqual([{ code: "UNKNOWN", count: 3, share: 1 }]);
  });
});
