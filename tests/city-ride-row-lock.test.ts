import { afterEach, describe, expect, it } from "vitest";
import { lockCityRideRow, lockCityRideRules, usesRowLocks } from "@/lib/city-rides/row-lock";

const originalDatabaseUrl = process.env.DATABASE_URL;

function fakeTx() {
  const calls: { method: string; args: unknown[] }[] = [];
  return {
    calls,
    tx: {
      $queryRaw: (...args: unknown[]) => {
        calls.push({ method: "query", args });
        return Promise.resolve([]);
      },
      $executeRaw: (...args: unknown[]) => {
        calls.push({ method: "execute", args });
        return Promise.resolve(0);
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
    // Void-returning advisory locks must use $executeRaw; $queryRaw cannot
    // deserialize a Postgres void column.
    expect(calls[0].method).toBe("execute");
    expect(String(calls[0].args[0]?.[0] ?? "")).toContain("pg_advisory_xact_lock_shared");
    expect(calls[1].method).toBe("execute");
    expect(String(calls[1].args[0]?.[0] ?? "")).toContain("pg_advisory_xact_lock(");
    expect(calls[2].method).toBe("query");
    expect(String(calls[2].args[0]?.[0] ?? "")).toContain('FROM "FareQuote"');
    expect(calls[3].method).toBe("query");
    expect(String(calls[3].args[0]?.[0] ?? "")).toContain('FROM "CityRideBooking"');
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
