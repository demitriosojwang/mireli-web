import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  groupBy: vi.fn(),
  queryRaw: vi.fn(),
  settlementFindUnique: vi.fn(),
  settlementCreate: vi.fn(),
  auditLogCreate: vi.fn(),
  platformConfigFindUnique: vi.fn(),
  founderPolicyFindFirst: vi.fn(),
  withdrawalAggregate: vi.fn(),
  refundAggregate: vi.fn(),
  transaction: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    ledgerPosting: { groupBy: mocks.groupBy },
    $queryRaw: mocks.queryRaw,
    settlement: { findUnique: mocks.settlementFindUnique, findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    platformConfig: { findUnique: mocks.platformConfigFindUnique, update: vi.fn() },
    founderPolicy: { findFirst: mocks.founderPolicyFindFirst },
    withdrawal: { aggregate: mocks.withdrawalAggregate, findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn() },
    refundRecord: { aggregate: mocks.refundAggregate },
    founderDistribution: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    journalEntry: { findMany: vi.fn() },
    driverWallet: { findMany: vi.fn() },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/daraja", () => ({ toMpesaMsISDN: (value: string) => value }));

import { closeSettlement, previewSettlement } from "@/lib/finance/settlement";

type TotalsRow = { accountId: string; direction: "debit" | "credit"; _sum: { amountMinor: number } };

/** A balanced company: fares collected, driver owed, commission earned. */
const balancedRows: TotalsRow[] = [
  { accountId: "passenger_collections", direction: "debit", _sum: { amountMinor: 1_000_000 } },
  { accountId: "unsettled_fare_liability", direction: "credit", _sum: { amountMinor: 300_000 } },
  { accountId: "driver_available", direction: "credit", _sum: { amountMinor: 650_000 } },
  { accountId: "mireli_commission_revenue", direction: "credit", _sum: { amountMinor: 40_000 } },
  { accountId: "mireli_platform_fees_revenue", direction: "credit", _sum: { amountMinor: 10_000 } },
];

const actor = { id: "admin-1", name: "Finance", identifier: "demitri@mireli.co.ke" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.groupBy.mockResolvedValue(balancedRows);
  mocks.queryRaw.mockResolvedValue([]);
  mocks.settlementFindUnique.mockResolvedValue(null);
  mocks.founderPolicyFindFirst.mockResolvedValue(null);
  mocks.platformConfigFindUnique.mockResolvedValue({
    id: "main",
    founderSharesJson: "[]",
    adminEmails: '["demitri@mireli.co.ke","admin@mireli.co.ke"]',
    withdrawalFeeMinor: 0,
  });
  mocks.withdrawalAggregate.mockResolvedValue({ _sum: { amountMinor: 0 } });
  mocks.refundAggregate.mockResolvedValue({ _sum: { amount: 0 } });
  mocks.settlementCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "settlement-1",
    status: "closed",
    createdAt: new Date(),
    closedAt: new Date(),
    closedBy: "demitri@mireli.co.ke",
    approvedBy: null,
    providerFundsVerified: false,
    ...data,
    distributions: ((data.distributions as { create?: Record<string, unknown>[] })?.create ?? []).map((row, index) => ({
      id: `dist-${index}`,
      status: "pending",
      payoutPhone: null,
      paidAt: null,
      failureReason: null,
      ...row,
    })),
  }));
  mocks.auditLogCreate.mockResolvedValue({});
  mocks.transaction.mockImplementation(async (work: (tx: unknown) => unknown) =>
    work({ settlement: { create: mocks.settlementCreate }, auditLog: { create: mocks.auditLogCreate } }),
  );
  mocks.audit.mockResolvedValue(undefined);
});

describe("monthly settlement safeguards", () => {
  it("refuses to close a period whose ledger does not balance", async () => {
    mocks.groupBy.mockResolvedValue([
      { accountId: "passenger_collections", direction: "debit", _sum: { amountMinor: 1_000_000 } },
    ]);
    await expect(closeSettlement({ period: "2026-11" }, actor)).rejects.toMatchObject({ code: "LEDGER_UNBALANCED" });
    expect(mocks.settlementCreate).not.toHaveBeenCalled();
  });

  it("records a period with no revenue without creating founder rows", async () => {
    mocks.groupBy.mockResolvedValue([]);
    const result = await closeSettlement({ period: "2026-11" }, actor);
    expect(result.settlement.distributableMinor).toBe(0);
    expect(result.settlement.retainedMinor).toBe(0);
    const created = mocks.settlementCreate.mock.calls[0][0].data as { distributions?: unknown };
    expect(created.distributions).toBeUndefined();
  });

  it("closes a balanced period: 30% retained and 50/50 between Mohammed and Demitrios", async () => {
    const result = await closeSettlement({ period: "2026-11", providerFundsVerified: true }, actor);

    expect(result.duplicate).toBe(false);
    // Eligible profit 50,000 minor. 30% retained = 15,000. Pool 35,000 → 17,500 each.
    expect(result.settlement.eligibleProfitMinor).toBe(50_000);
    expect(result.settlement.retainedMinor).toBe(15_000);
    expect(result.settlement.distributableMinor).toBe(35_000);
    expect(result.settlement.retentionBps).toBe(3000);
    const created = mocks.settlementCreate.mock.calls[0][0].data as {
      distributions: { create: { ownerName: string; founderKey: string; shareBps: number; amountMinor: number }[] };
      distributableMinor: number;
      eligibleProfitMinor: number;
      retainedMinor: number;
      driverEarningsMinor: number;
    };
    // Distributable is company revenue minus deductions — never driver earnings.
    expect(created.eligibleProfitMinor).toBe(50_000);
    expect(created.retainedMinor).toBe(15_000);
    expect(created.distributableMinor).toBe(35_000);
    expect(created.driverEarningsMinor).toBe(650_000);
    expect(created.distributions.create).toEqual([
      { ownerName: "Mohammed", founderKey: "mohammed", shareBps: 5000, amountMinor: 17_500 },
      { ownerName: "Demitrios", founderKey: "demitrios", shareBps: 5000, amountMinor: 17_500 },
    ]);
    expect(created.distributions.create.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(35_000);
    expect(created.retainedMinor + created.distributions.create.reduce((sum, row) => sum + row.amountMinor, 0))
      .toBe(created.eligibleProfitMinor);
  });

  it("uses an approved active policy when one exists", async () => {
    mocks.founderPolicyFindFirst.mockResolvedValue({
      id: "policy-1",
      version: 2,
      sharesJson: '[{"key":"mohammed","name":"Mohammed","shareBps":5000},{"key":"demitrios","name":"Demitrios","shareBps":5000}]',
      retentionBps: 4000,
      disbursementDay: 5,
      status: "approved",
      active: true,
    });
    const result = await closeSettlement({ period: "2026-11" }, actor);
    expect(result.settlement.retentionBps).toBe(4000);
    expect(result.settlement.retainedMinor).toBe(20_000);
    expect(result.settlement.distributableMinor).toBe(30_000);
    expect(result.settlement.distributions.map((row) => row.amountMinor)).toEqual([15_000, 15_000]);
  });

  it("deducts payment charges, tax provisions and reserves before calculating profit", async () => {
    mocks.groupBy.mockResolvedValue([
      ...balancedRows,
      { accountId: "operating_expense", direction: "debit", _sum: { amountMinor: 2_000 } },
      { accountId: "payment_charges_expense", direction: "debit", _sum: { amountMinor: 1_500 } },
      { accountId: "tax_provision", direction: "credit", _sum: { amountMinor: 2_500 } },
      { accountId: "company_reserves", direction: "credit", _sum: { amountMinor: 1_000 } },
    ]);
    const result = await closeSettlement({ period: "2026-11" }, actor);
    // 50,000 revenue − 2,000 − 1,500 − 2,500 − 1,000 = 43,000 eligible (KSh 430).
    // 30% retention = KSh 129; pool KSh 301 → KSh 150 each, odd KSh 1 retained.
    expect(result.settlement.paymentChargesMinor).toBe(1_500);
    expect(result.settlement.taxProvisionsMinor).toBe(2_500);
    expect(result.settlement.reservesMinor).toBe(1_000);
    expect(result.settlement.eligibleProfitMinor).toBe(43_000);
    expect(result.settlement.retainedMinor).toBe(13_000);
    expect(result.settlement.distributableMinor).toBe(30_000);
    expect(result.settlement.distributions.map((row) => row.amountMinor)).toEqual([15_000, 15_000]);
  });

  it("returns the existing close instead of closing a period twice", async () => {
    mocks.settlementFindUnique.mockResolvedValue({
      id: "settlement-existing",
      period: "2026-11",
      status: "closed",
      collectedMinor: 0, driverEarningsMinor: 0, commissionMinor: 0, feesMinor: 0,
      payoutsMinor: 0, refundsMinor: 0, operatingExpensesMinor: 0, distributableMinor: 0,
      driverLiabilityMinor: 0, companyCashMinor: 0, providerFundsVerified: true,
      closedAt: new Date(), closedBy: "admin", approvedBy: null, createdAt: new Date(),
      distributions: [],
    });
    const result = await closeSettlement({ period: "2026-11" }, actor);
    expect(result.duplicate).toBe(true);
    expect(mocks.settlementCreate).not.toHaveBeenCalled();
  });

  it("does not allow a period that has not ended to be closed", async () => {
    await expect(closeSettlement({ period: "2099-01" }, actor, { now: new Date("2026-12-29T10:00:00+03:00") }))
      .rejects.toMatchObject({ code: "PERIOD_NOT_CLOSED" });
  });

  it("previews the next period with retention and founder amounts that add back", async () => {
    const preview = await previewSettlement("2026-11");
    expect(preview.figures.eligibleProfitMinor).toBe(50_000);
    expect(preview.retainedMinor).toBe(15_000);
    expect(preview.distributableMinor).toBe(35_000);
    expect(preview.distributions.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(35_000);
    expect(preview.distributions.map((row) => row.amountMinor)).toEqual([17_500, 17_500]);
    expect(preview.distributions.every((row) => row.amountMinor % 100 === 0)).toBe(true);
    expect(preview.canDistribute).toBe(true);
  });
});
