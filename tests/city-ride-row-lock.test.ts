import { afterEach, describe, expect, it } from "vitest";
import { lockCityRideRow, lockCityRideRules, usesRowLocks } from "@/lib/city-rides/row-lock";

const originalDatabaseUrl = process.env.DATABASE_URL;

function fakeTx() {
  const calls: unknown[][] = [];
  return {
    calls,
    tx: {
      $queryRaw: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve([]);
      },
    } as never,
  };
}

afterEach(() => {
  if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
});

describe("city ride row locks", () => {
  it("keeps Postgres advisory and row locks for real databases", async () => {
    process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/mireli";
    expect(usesRowLocks()).toBe(true);
    const { tx, calls } = fakeTx();
    await lockCityRideRules(tx, true);
    await lockCityRideRules(tx);
    await lockCityRideRow(tx, "FareQuote", "quote-1");
    await lockCityRideRow(tx, "CityRideBooking", "booking-1");
    expect(calls).toHaveLength(4);
    expect(String(calls[0][0]?.[0] ?? "")).toContain("pg_advisory_xact_lock_shared");
    expect(String(calls[1][0]?.[0] ?? "")).toContain("pg_advisory_xact_lock(");
    expect(String(calls[2][0]?.[0] ?? "")).toContain('FROM "FareQuote"');
    expect(String(calls[3][0]?.[0] ?? "")).toContain('FROM "CityRideBooking"');
  });

  it("skips Postgres-only locks on the SQLite local preview database", async () => {
    process.env.DATABASE_URL = "file:./preview.db";
    expect(usesRowLocks()).toBe(false);
    const { tx, calls } = fakeTx();
    await lockCityRideRules(tx, true);
    await lockCityRideRules(tx);
    await lockCityRideRow(tx, "FareQuote", "quote-1");
    await lockCityRideRow(tx, "CityRideBooking", "booking-1");
    expect(calls).toHaveLength(0);
  });
});
