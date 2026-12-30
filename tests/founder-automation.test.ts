import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  founderPolicyFindFirst: vi.fn(),
  settlementFindUnique: vi.fn(),
  founderBeneficiaryFindMany: vi.fn(),
  platformConfigFindUnique: vi.fn(),
  closeSettlement: vi.fn(),
  payDistribution: vi.fn(),
  settlementFigures: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    founderPolicy: { findFirst: mocks.founderPolicyFindFirst },
    settlement: { findUnique: mocks.settlementFindUnique },
    founderBeneficiary: { findMany: mocks.founderBeneficiaryFindMany },
    platformConfig: { findUnique: mocks.platformConfigFindUnique },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/finance/settlement", () => ({
  closeSettlement: mocks.closeSettlement,
  payDistribution: mocks.payDistribution,
  settlementFigures: mocks.settlementFigures,
}));
vi.mock("@/lib/daraja", () => ({ toMpesaMsISDN: (value: string) => value }));

import { runMonthlyFounderSettlement } from "@/lib/finance/founders";

type DistStatus = "pending" | "approved" | "submitted" | "processing" | "paid" | "failed";

type WithdrawalRow = {
  id: string; reference: string; status: string; amountMinor: number; receivedMinor: number;
  requestedAt: Date; submittedAt: Date | null; settledAt: Date | null; failureReason: string | null;
  reviewNote: string | null; attempts: never[];
};

function withdrawal(status: string, reference: string): WithdrawalRow {
  return {
    id: `wd-${reference}`, reference, status, amountMinor: 8_050_000, receivedMinor: 0,
    requestedAt: new Date("2026-12-05T09:00:00+03:00"), submittedAt: null, settledAt: null,
    failureReason: status === "failed" ? "Insufficient M-PESA float" : null, reviewNote: null, attempts: [],
  };
}

function distribution(founderKey: "mohammed" | "demitrios", status: DistStatus, latest?: WithdrawalRow) {
  return {
    id: founderKey === "mohammed" ? "dist-m" : "dist-d",
    ownerName: founderKey === "mohammed" ? "Mohammed" : "Demitrios",
    founderKey,
    shareBps: 5000,
    amountMinor: 8_050_000,
    status,
    payoutPhone: "254700000001",
    retryCount: 0,
    paidAt: status === "paid" ? new Date("2026-12-05T09:05:00+03:00") : null,
    failureReason: status === "failed" ? "Insufficient M-PESA float" : null,
    createdAt: new Date("2026-11-30T23:59:00+03:00"),
    withdrawals: latest ? [latest] : [],
  };
}

function settlementRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "settlement-1",
    period: "2026-11",
    status: "distributed",
    collectedMinor: 30_000_000,
    driverEarningsMinor: 22_000_000,
    commissionMinor: 4_000_000,
    feesMinor: 1_000_000,
    payoutsMinor: 21_500_000,
    refundsMinor: 100_000,
    operatingExpensesMinor: 2_000_000,
    paymentChargesMinor: 200_000,
    taxProvisionsMinor: 500_000,
    reservesMinor: 1_200_000,
    eligibleProfitMinor: 23_000_000,
    retentionBps: 3000,
    retainedMinor: 6_900_000,
    distributableMinor: 16_100_000,
    autoClosed: true,
    driverLiabilityMinor: 500_000,
    companyCashMinor: 20_000_000,
    providerFundsVerified: true,
    closedAt: new Date("2026-11-30T23:59:00+03:00"),
    closedBy: "system",
    approvedBy: "admin2@mireli.co.ke",
    createdAt: new Date("2026-11-30T23:59:00+03:00"),
    distributions: [distribution("mohammed", "approved"), distribution("demitrios", "approved")],
    ...overrides,
  };
}

const policyRow = {
  id: "policy-1",
  version: 1,
  sharesJson: JSON.stringify([
    { key: "mohammed", name: "Mohammed", shareBps: 5000 },
    { key: "demitrios", name: "Demitrios", shareBps: 5000 },
  ]),
  retentionBps: 3000,
  disbursementDay: 5,
  status: "approved",
  active: true,
  createdBy: "admin1@mireli.co.ke",
  approvedBy: "admin2@mireli.co.ke",
  secondApproverId: "admin1@mireli.co.ke",
  approvedAt: new Date("2026-12-01T10:00:00+03:00"),
  activatedBy: "admin1@mireli.co.ke",
  activatedAt: new Date("2026-12-01T10:05:00+03:00"),
  note: null,
  createdAt: new Date("2026-11-30T10:00:00+03:00"),
};

let currentSettlement: ReturnType<typeof settlementRow> | null;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED", "true");
  vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "true");
  currentSettlement = settlementRow();
  mocks.founderPolicyFindFirst.mockResolvedValue(policyRow);
  mocks.founderBeneficiaryFindMany.mockResolvedValue([
    { founderKey: "mohammed", status: "approved", method: "mpesa" },
    { founderKey: "demitrios", status: "approved", method: "mpesa" },
  ]);
  mocks.platformConfigFindUnique.mockResolvedValue({ payoutsPaused: false });
  mocks.settlementFindUnique.mockImplementation(async () => currentSettlement);
  mocks.settlementFigures.mockResolvedValue({ companyCashMinor: 20_000_000 });
  mocks.audit.mockResolvedValue(undefined);
  mocks.closeSettlement.mockImplementation(async () => {
    currentSettlement = settlementRow({
      status: "closed",
      providerFundsVerified: false,
      approvedBy: null,
      distributions: [distribution("mohammed", "pending"), distribution("demitrios", "pending")],
    });
    return { duplicate: false, settlement: currentSettlement };
  });
  mocks.payDistribution.mockImplementation(async (distributionId: string) => {
    if (currentSettlement && distributionId === "dist-m") {
      currentSettlement = {
        ...currentSettlement,
        distributions: currentSettlement.distributions.map((row) =>
          row.id === "dist-m" ? distribution("mohammed", "submitted", withdrawal("processing", "WD-M-1")) : row,
        ),
      };
    }
    if (currentSettlement && distributionId === "dist-d") {
      currentSettlement = {
        ...currentSettlement,
        distributions: currentSettlement.distributions.map((row) =>
          row.id === "dist-d" ? distribution("demitrios", "submitted", withdrawal("processing", "WD-D-1")) : row,
        ),
      };
    }
    return { duplicate: false, withdrawalReference: distributionId === "dist-m" ? "WD-M-1" : "WD-D-1", status: "processing" };
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const november = new Date("2026-12-02T09:00:00+03:00");
const dec5 = new Date("2026-12-05T09:00:00+03:00");

describe("monthly founder settlement automation", () => {
  it("does not auto-close during the reconciliation window on day 2", async () => {
    currentSettlement = null;
    const run = await runMonthlyFounderSettlement({ now: november });
    expect(mocks.closeSettlement).not.toHaveBeenCalled();
    expect(run.period).toBe("2026-11");
    expect(run.autoClosed).toBe(false);
    expect(run.status).toBe("waiting");
    expect(run.reason).toBe("RECONCILIATION_WINDOW_OPEN");
    expect(run.plan.actions.every((action) => action.action === "hold")).toBe(true);
    expect(mocks.payDistribution).not.toHaveBeenCalled();
    expect(run.statement).toBeNull();
  });

  it("auto-closes the previous month on day 4 after reconciliation and waits for approval", async () => {
    currentSettlement = null;
    const now = new Date("2026-12-04T09:00:00+03:00");
    const run = await runMonthlyFounderSettlement({ now });
    expect(mocks.closeSettlement).toHaveBeenCalledWith({ period: "2026-11", autoClosed: true }, expect.anything(), { now });
    expect(run.period).toBe("2026-11");
    expect(run.autoClosed).toBe(true);
    expect(run.status).toBe("waiting");
    expect(run.reason).toBe("WAITING_FOR_APPROVAL");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
    expect(run.statement).not.toBeNull();
  });

  it("does not report a closed settlement not yet approved or paid with profit as no distributable profit", async () => {
    currentSettlement = settlementRow({
      status: "closed",
      providerFundsVerified: false,
      approvedBy: null,
      distributions: [],
    });
    const run = await runMonthlyFounderSettlement({ now: new Date("2026-12-04T09:00:00+03:00") });
    expect(run.status).toBe("waiting");
    expect(run.reason).toBe("WAITING_FOR_APPROVAL");
    expect(run.statement?.payoutStatus).toBe("waiting_for_approval");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("pays both entitlements on day 5 when every gate is open", async () => {
    currentSettlement = settlementRow();
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.status).toBe("ready");
    expect(run.results.map((result) => [result.founderKey, result.ok, result.payoutReference])).toEqual([
      ["mohammed", true, "WD-M-1"],
      ["demitrios", true, "WD-D-1"],
    ]);
    expect(mocks.payDistribution).toHaveBeenCalledTimes(2);
    expect(mocks.payDistribution.mock.calls.map((call) => call[0])).toEqual(["dist-m", "dist-d"]);
  });

  it("keeps actual payments disabled while the auto-disbursement flag is off", async () => {
    vi.stubEnv("MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED", "false");
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.status).toBe("blocked");
    expect(run.reason).toBe("AUTO_DISBURSEMENTS_DISABLED");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("waits before day 5 even when approved", async () => {
    currentSettlement = settlementRow();
    const run = await runMonthlyFounderSettlement({ now: new Date("2026-12-04T09:00:00+03:00") });
    expect(run.status).toBe("waiting");
    expect(run.reason).toBe("WAITING_FOR_DISBURSEMENT_DAY");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("retries only the unpaid entitlement after the other founder was paid", async () => {
    currentSettlement = settlementRow({
      distributions: [
        distribution("mohammed", "paid", withdrawal("succeeded", "WD-M-OK")),
        distribution("demitrios", "failed", withdrawal("failed", "WD-D-FAIL")),
      ],
    });
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.results).toHaveLength(1);
    expect(run.results[0]).toMatchObject({ founderKey: "demitrios", action: "retry", ok: true });
    expect(mocks.payDistribution).toHaveBeenCalledTimes(1);
    expect(mocks.payDistribution).toHaveBeenCalledWith("dist-d", {}, expect.anything());
    // A second run after both are paid sends nothing.
    currentSettlement = settlementRow({
      distributions: [
        distribution("mohammed", "paid", withdrawal("succeeded", "WD-M-OK")),
        distribution("demitrios", "paid", withdrawal("succeeded", "WD-D-OK")),
      ],
    });
    mocks.payDistribution.mockClear();
    const duplicate = await runMonthlyFounderSettlement({ now: dec5 });
    expect(duplicate.status).toBe("paid");
    expect(duplicate.reason).toBe("BOTH_FOUNDERS_PAID");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("holds a delayed payout and still pays only the other ready founder", async () => {
    currentSettlement = settlementRow({
      distributions: [
        distribution("mohammed", "submitted", withdrawal("processing", "WD-M-PROC")),
        distribution("demitrios", "approved"),
      ],
    });
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.plan.actions[0]).toMatchObject({ founderKey: "mohammed", action: "hold", reason: "PAYOUT_IN_FLIGHT" });
    expect(run.results.map((result) => result.founderKey)).toEqual(["demitrios"]);
    expect(mocks.payDistribution).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when both payouts are delayed or unknown", async () => {
    currentSettlement = settlementRow({
      distributions: [
        distribution("mohammed", "submitted", withdrawal("unknown", "WD-M-UNK")),
        distribution("demitrios", "submitted", withdrawal("processing", "WD-D-PROC")),
      ],
    });
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.status).toBe("in_progress");
    expect(run.reason).toBe("PAYOUT_IN_FLIGHT");
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("preserves the unpaid entitlement when a payout cannot start", async () => {
    currentSettlement = settlementRow();
    mocks.payDistribution
      .mockImplementationOnce(async () => {
        currentSettlement = settlementRow({
          distributions: [
            distribution("mohammed", "submitted", withdrawal("processing", "WD-M-1")),
            distribution("demitrios", "approved"),
          ],
        });
        return { duplicate: false, withdrawalReference: "WD-M-1", status: "processing" };
      })
      .mockRejectedValueOnce(new Error("provider unavailable"));
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.results).toHaveLength(2);
    expect(run.results[0]).toMatchObject({ founderKey: "mohammed", ok: true });
    expect(run.results[1]).toMatchObject({ founderKey: "demitrios", ok: false, errorCode: "PAYOUT_FAILED" });
    expect(run.status).toBe("partially_ready");
    expect(run.reason).toBe("PAYOUT_START_FAILED");
    expect(run.explanation).toMatch(/preserved for safe retry/i);
  });

  it("pays neither founder and states why when profit is not distributable", async () => {
    currentSettlement = settlementRow({
      eligibleProfitMinor: 0,
      retainedMinor: 0,
      distributableMinor: 0,
      distributions: [],
    });
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.status).toBe("no_distributable_profit");
    expect(run.reason).toBe("NO_DISTRIBUTABLE_PROFIT");
    expect(run.explanation).toMatch(/no distributable profit/i);
    expect(mocks.payDistribution).not.toHaveBeenCalled();
  });

  it("blocks when either beneficiary account is bank-only and not configured", async () => {
    mocks.founderBeneficiaryFindMany.mockResolvedValue([
      { founderKey: "mohammed", status: "approved", method: "mpesa" },
      { founderKey: "demitrios", status: "approved", method: "bank" },
    ]);
    currentSettlement = settlementRow();
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.plan.actions.find((action) => action.founderKey === "demitrios")).toMatchObject({
      action: "blocked", reason: "BANK_TRANSFER_NOT_CONFIGURED",
    });
    expect(run.results.map((result) => result.founderKey)).toEqual(["mohammed"]);
    expect(mocks.payDistribution).toHaveBeenCalledTimes(1);
  });

  it("delivers identical statements to both founders with payout references and reconciliation", async () => {
    currentSettlement = settlementRow({
      distributions: [
        distribution("mohammed", "paid", withdrawal("succeeded", "WD-M-OK")),
        distribution("demitrios", "failed", withdrawal("failed", "WD-D-FAIL")),
      ],
    });
    // The retry starts a new withdrawal; the read-only statement keeps the
    // original failure record until the provider callback settles it.
    mocks.payDistribution.mockResolvedValueOnce({ duplicate: false, withdrawalReference: "WD-D-RETRY", status: "processing" });
    const run = await runMonthlyFounderSettlement({ now: dec5 });
    expect(run.statement).not.toBeNull();
    const statement = run.statement!;
    expect(statement.founders).toHaveLength(2);
    expect(statement.founders[0].amountMinor).toBe(statement.founders[1].amountMinor);
    expect(statement.founders.map((founder) => founder.shareBps)).toEqual([5000, 5000]);
    expect(statement.reconciled).toMatchObject({
      passengerCollectionsMinor: 30_000_000,
      driverOperatorPayablesMinor: 500_000,
      paymentChargesMinor: 200_000,
      taxProvisionsMinor: 500_000,
      reservesMinor: 1_200_000,
      eligibleProfitMinor: 23_000_000,
      retainedMinor: 6_900_000,
      distributableToFoundersMinor: 16_100_000,
    });
    expect(statement.founders[0].reconciliationRecords[0]).toMatchObject({ payoutReference: "WD-M-OK", status: "succeeded" });
    expect(statement.founders[1].reconciliationRecords[0]).toMatchObject({ payoutReference: "WD-D-FAIL", status: "failed" });
  });
});
