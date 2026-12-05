import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: {} }));

import {
  kesToMinor,
  nairobiMonthRange,
  nairobiPeriod,
  splitByBps,
} from "@/lib/finance/money";
import { postJournal, validatePostings } from "@/lib/finance/ledger";
import {
  MAX_COMMISSION_BPS,
  computeAllocation,
  pickPolicy,
  type ResolvedPolicy,
} from "@/lib/finance/commission";
import { ledgerTxFixture } from "./helpers/ledger-fixture";
import { founderShares } from "@/lib/finance/settlement";

function policy(overrides: Partial<ResolvedPolicy> = {}): ResolvedPolicy {
  return {
    id: "policy-1",
    name: "Standard",
    kind: "percentage",
    rateBps: 1500,
    fixedAmountMinor: 0,
    driverId: null,
    vehicleCategory: "charter",
    promotional: false,
    effectiveFrom: new Date("2026-01-01T00:00:00Z"),
    snapshot: "{}",
    ...overrides,
  };
}

describe("money arithmetic", () => {
  it("converts whole shillings to integer minor units", () => {
    expect(kesToMinor(2000)).toBe(200_000);
    expect(kesToMinor(0)).toBe(0);
    // Legacy columns are whole shillings; a fractional shilling is a bug.
    expect(() => kesToMinor(12.5)).toThrow();
  });

  it("refuses amounts that cannot be represented exactly", () => {
    expect(() => kesToMinor(-1)).toThrow();
    expect(() => kesToMinor(Number.NaN)).toThrow();
    expect(() => kesToMinor(10.001)).toThrow();
  });

  it("splits a distribution into parts that add back to the total", () => {
    const parts = splitByBps(100_000, [
      { name: "A", shareBps: 5000 },
      { name: "B", shareBps: 3000 },
      { name: "C", shareBps: 2000 },
    ]);
    expect(parts.map((part) => part.amountMinor)).toEqual([50_000, 30_000, 20_000]);
  });

  it("distributes an indivisible remainder without losing a unit", () => {
    const parts = splitByBps(101, [
      { name: "A", shareBps: 3333 },
      { name: "B", shareBps: 3333 },
      { name: "C", shareBps: 3334 },
    ]);
    expect(parts.reduce((sum, part) => sum + part.amountMinor, 0)).toBe(101);
  });

  it("rejects founder shares that do not total 100%", () => {
    expect(() => splitByBps(1000, [{ name: "A", shareBps: 5000 }, { name: "B", shareBps: 4000 }])).toThrow();
  });

  it("resolves Nairobi periods and month boundaries", () => {
    expect(nairobiPeriod(new Date("2026-11-30T22:00:00Z"))).toBe("2026-12");
    const { start, end } = nairobiMonthRange("2026-11");
    expect(start.toISOString()).toBe("2026-10-31T21:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-30T21:00:00.000Z");
  });
});

describe("double-entry ledger", () => {
  it("accepts a balanced journal", () => {
    expect(() =>
      validatePostings([
        { account: "passenger_collections", direction: "debit", amountMinor: 200_000 },
        { account: "unsettled_fare_liability", direction: "credit", amountMinor: 200_000 },
      ]),
    ).not.toThrow();
  });

  it("rejects an unbalanced journal, zero postings and unknown accounts", () => {
    expect(() =>
      validatePostings([
        { account: "passenger_collections", direction: "debit", amountMinor: 200_000 },
        { account: "unsettled_fare_liability", direction: "credit", amountMinor: 199_999 },
      ]),
    ).toThrow(/balance/i);
    expect(() =>
      validatePostings([
        { account: "passenger_collections", direction: "debit", amountMinor: 0 },
        { account: "unsettled_fare_liability", direction: "credit", amountMinor: 0 },
      ]),
    ).toThrow();
    expect(() =>
      validatePostings([
        { account: "not_an_account" as never, direction: "debit", amountMinor: 100 },
        { account: "unsettled_fare_liability", direction: "credit", amountMinor: 100 },
      ]),
    ).toThrow();
  });

  it("posts a journal once per source key", async () => {
    const tx = ledgerTxFixture();
    const params = {
      sourceKey: "collection:booking-1",
      kind: "collection" as const,
      description: "Passenger collection",
      actorId: "system",
      actorRole: "system" as const,
      postings: [
        { account: "passenger_collections" as const, direction: "debit" as const, amountMinor: 200_000 },
        { account: "unsettled_fare_liability" as const, direction: "credit" as const, amountMinor: 200_000 },
      ],
    };
    const first = await postJournal(tx as never, params);
    const second = await postJournal(tx as never, params);
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(second.reference).toBe(first.reference);
    expect(tx.__journals.size).toBe(1);
  });
});

describe("commission engine", () => {
  it("prefers a driver contract over category, promotion and default", () => {
    const picked = pickPolicy(
      [
        policy({ id: "default" }),
        policy({ id: "promo", promotional: true, rateBps: 1000 }),
        policy({ id: "category", vehicleCategory: "charter", rateBps: 1200 }),
        policy({ id: "contract", driverId: "driver-1", rateBps: 900, effectiveFrom: new Date("2026-02-01T00:00:00Z") }),
      ],
      "charter",
    );
    expect(picked?.id).toBe("contract");
  });

  it("picks the most recently effective policy at the same precedence", () => {
    const picked = pickPolicy(
      [
        policy({ id: "old", effectiveFrom: new Date("2026-01-01T00:00:00Z") }),
        policy({ id: "new", effectiveFrom: new Date("2026-03-01T00:00:00Z") }),
      ],
      "charter",
    );
    expect(picked?.id).toBe("new");
  });

  it("ignores policies for another vehicle category", () => {
    expect(pickPolicy([policy({ vehicleCategory: "shared" })], "charter")).toBeNull();
  });

  it("keeps the commission inside the NTSA 18% cap", () => {
    expect(MAX_COMMISSION_BPS).toBe(1800);
  });

  it("splits a charter fare into commission, fee and driver earnings that add back", () => {
    const allocation = computeAllocation({
      fareMinor: 200_000,
      surchargeMinor: 0,
      platformFeeMinor: 5000,
      isCharter: true,
      policy: policy({ rateBps: 1500 }),
    });
    expect(allocation.platformShareMinor).toBe(30_000);
    expect(allocation.commissionMinor).toBe(25_000);
    expect(allocation.platformFeeMinor).toBe(5000);
    expect(allocation.netMinor).toBe(170_000);
    expect(allocation.commissionMinor + allocation.platformFeeMinor + allocation.netMinor).toBe(200_000);
  });

  it("adds the per-seat fee on shared bookings", () => {
    const allocation = computeAllocation({
      fareMinor: 50_000,
      surchargeMinor: 0,
      platformFeeMinor: 5000,
      isCharter: false,
      policy: policy({ rateBps: 0, kind: "fixed", fixedAmountMinor: 0 }),
    });
    expect(allocation.platformFeeMinor).toBe(5000);
    expect(allocation.netMinor).toBe(45_000);
  });

  it("withholds inclusive VAT before the platform fee and waives charter commission for stage charters", () => {
    const allocation = computeAllocation({
      fareMinor: 192_000,
      surchargeMinor: 0,
      platformFeeMinor: 20_000,
      vatMinor: 30_720,
      commissionExempt: true,
      isCharter: false,
      policy: policy({ rateBps: 1500 }),
    });
    expect(allocation.platformFeeMinor).toBe(20_000);
    expect(allocation.commissionMinor).toBe(0);
    expect(allocation.netMinor).toBe(141_280);
    expect(allocation.platformFeeMinor + allocation.commissionMinor + allocation.netMinor + 30_720).toBe(192_000);
  });

  it("never charges commission on the home surcharge", () => {
    const allocation = computeAllocation({
      fareMinor: 200_000,
      surchargeMinor: 20_000,
      platformFeeMinor: 5000,
      isCharter: true,
      policy: policy({ rateBps: 1500 }),
    });
    // The 15% share (27,000) already contains the 5,000 fee, so the commission
    // line is 22,000 and the driver keeps the surcharge in full.
    expect(allocation.platformShareMinor).toBe(27_000);
    expect(allocation.commissionMinor).toBe(22_000);
    expect(allocation.netMinor).toBe(173_000);
    expect(allocation.commissionMinor + allocation.platformFeeMinor + allocation.netMinor).toBe(200_000);
  });

  it("supports fixed commissions", () => {
    const allocation = computeAllocation({
      fareMinor: 100_000,
      surchargeMinor: 0,
      platformFeeMinor: 0,
      isCharter: true,
      policy: policy({ kind: "fixed", fixedAmountMinor: 10_000, rateBps: 0 }),
    });
    expect(allocation.commissionMinor).toBe(10_000);
    expect(allocation.netMinor).toBe(90_000);
  });

  it("refuses charges that exceed the fare", () => {
    expect(() =>
      computeAllocation({
        fareMinor: 10_000,
        surchargeMinor: 9000,
        platformFeeMinor: 5000,
        isCharter: true,
        policy: policy(),
      }),
    ).toThrow();
  });

  it("rounds to the nearest minor unit deterministically", () => {
    const allocation = computeAllocation({
      fareMinor: 101,
      surchargeMinor: 0,
      platformFeeMinor: 0,
      isCharter: true,
      policy: policy({ rateBps: 1500 }),
    });
    expect(allocation.commissionMinor).toBe(15);
    expect(allocation.netMinor).toBe(86);
  });
});

describe("founder distribution policy", () => {
  it("is configurable and never assumed to be 50/50", () => {
    expect(founderShares('[{"name":"Amina","shareBps":6000},{"name":"Ben","shareBps":4000}]')).toEqual([
      { name: "Amina", shareBps: 6000 },
      { name: "Ben", shareBps: 4000 },
    ]);
  });

  it("rejects a policy that does not add up to 100%", () => {
    expect(() => founderShares('[{"name":"Amina","shareBps":5000},{"name":"Ben","shareBps":4000}]')).toThrow();
  });

  it("rejects malformed or hostile policies", () => {
    expect(() => founderShares("not json")).toThrow();
    expect(founderShares("[]")).toEqual([]);
    expect(() => founderShares('[{"name":"Amina","shareBps":10001}]')).toThrow();
  });
});
