import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISBURSEMENT_DAY,
  DEFAULT_RETENTION_BPS,
  FOUNDER_DEFINITIONS,
  computeFounderAllocation,
  monthlySchedulePhase,
  parseFounderSharesJson,
  validateDisbursementDay,
  validateFounderShares,
  validateRetentionBps,
} from "@/lib/finance/founder-policy";
import { planFounderDisbursement, type PlanInput } from "@/lib/finance/founders";

const KSH = 100;

describe("founder policy and retention calculation", () => {
  it("locks the split to Mohammed 50% and Demitrios 50%", () => {
    expect(FOUNDER_DEFINITIONS).toEqual([
      { key: "mohammed", name: "Mohammed", shareBps: 5000 },
      { key: "demitrios", name: "Demitrios", shareBps: 5000 },
    ]);
    expect(validateFounderShares(FOUNDER_DEFINITIONS)).toEqual(FOUNDER_DEFINITIONS);
    expect(parseFounderSharesJson(JSON.stringify(FOUNDER_DEFINITIONS))).toEqual(FOUNDER_DEFINITIONS);
  });

  it("rejects any unilateral or unequal split", () => {
    expect(() => validateFounderShares([
      { key: "mohammed", name: "Mohammed", shareBps: 6000 },
      { key: "demitrios", name: "Demitrios", shareBps: 4000 },
    ])).toThrow(/50%/);
    expect(() => validateFounderShares([
      { key: "mohammed", name: "Amina", shareBps: 5000 },
      { key: "demitrios", name: "Demitrios", shareBps: 5000 },
    ])).toThrow(/names/);
    expect(() => validateFounderShares([{ key: "mohammed", name: "Mohammed", shareBps: 5000 }])).toThrow(/two founders/);
    expect(() => validateFounderShares([
      { key: "mohammed", shareBps: 5000 },
      { key: "demitrios", shareBps: 5000 },
      { key: "other", shareBps: 0 },
    ])).toThrow();
  });

  it("calculates the directive example: KSh 230,000 eligible → KSh 69,000 retained, KSh 80,500 each", () => {
    const allocation = computeFounderAllocation(230_000 * KSH, 3000);
    expect(allocation.eligibleProfitMinor).toBe(230_000 * KSH);
    expect(allocation.retainedMinor).toBe(69_000 * KSH);
    expect(allocation.distributableMinor).toBe(161_000 * KSH);
    expect(allocation.perFounderMinor).toBe(80_500 * KSH);
    expect(allocation.roundingRemainderMinor).toBe(0);
    expect(allocation.shares).toEqual([
      { key: "mohammed", name: "Mohammed", shareBps: 5000, amountMinor: 80_500 * KSH },
      { key: "demitrios", name: "Demitrios", shareBps: 5000, amountMinor: 80_500 * KSH },
    ]);
    expect(allocation.retainedMinor + allocation.distributableMinor).toBe(allocation.eligibleProfitMinor);
  });

  it("retains any indivisible remainder transparently and never prefers one founder", () => {
    // KSh 100,001 eligible → 30% retained KSh 30,000, pool KSh 70,001.
    // KSh 35,000 each and the odd KSh 1 stays with the company.
    const allocation = computeFounderAllocation(100_001 * KSH, 3000);
    expect(allocation.retainedMinor).toBe(30_001 * KSH);
    expect(allocation.distributableMinor).toBe(70_000 * KSH);
    expect(allocation.perFounderMinor).toBe(35_000 * KSH);
    expect(allocation.roundingRemainderMinor).toBe(1 * KSH);
    expect(allocation.shares[0].amountMinor).toBe(allocation.shares[1].amountMinor);
    expect(allocation.retainedMinor + allocation.distributableMinor).toBe(100_001 * KSH);
  });

  it("floors sub-shilling profit to whole shillings before splitting", () => {
    const allocation = computeFounderAllocation(10_050, 3000); // KSh 100.50
    expect(allocation.eligibleProfitMinor).toBe(10_000);
    expect(allocation.retainedMinor).toBe(3_000);
    expect(allocation.distributableMinor).toBe(7_000);
    expect(allocation.perFounderMinor).toBe(3_500);
  });

  it("supports 0% and 100% retention and rejects invalid values", () => {
    expect(computeFounderAllocation(10_000, 0).distributableMinor).toBe(10_000);
    expect(computeFounderAllocation(10_000, 10_000).distributableMinor).toBe(0);
    expect(validateRetentionBps(DEFAULT_RETENTION_BPS)).toBe(3000);
    expect(validateDisbursementDay(DEFAULT_DISBURSEMENT_DAY)).toBe(5);
    expect(() => computeFounderAllocation(-1, 3000)).toThrow();
    expect(() => computeFounderAllocation(10_000, 10_001)).toThrow();
    expect(() => computeFounderAllocation(1.5, 3000)).toThrow();
  });

  it("maps the Kenya monthly schedule phases", () => {
    expect(monthlySchedulePhase(new Date("2026-12-02T10:00:00+03:00")).phase).toBe("reconciliation");
    expect(monthlySchedulePhase(new Date("2026-12-04T10:00:00+03:00")).phase).toBe("approval");
    expect(monthlySchedulePhase(new Date("2026-12-05T00:30:00+03:00")).phase).toBe("disbursement");
    // 2026-12-04 23:30 UTC is already 5 December in Nairobi.
    expect(monthlySchedulePhase(new Date("2026-12-04T23:30:00Z")).dayOfMonth).toBe(5);
  });
});

function basePlan(overrides: Partial<PlanInput> = {}): PlanInput {
  return {
    now: new Date("2026-12-05T09:00:00+03:00"),
    settlement: {
      period: "2026-11",
      status: "distributed",
      providerFundsVerified: true,
      eligibleProfitMinor: 23_000_000,
      retainedMinor: 6_900_000,
      distributableMinor: 16_100_000,
      retentionBps: 3000,
      distributions: [
        { id: "dist-m", ownerName: "Mohammed", founderKey: "mohammed", shareBps: 5000, amountMinor: 8_050_000, status: "approved", latestWithdrawal: null },
        { id: "dist-d", ownerName: "Demitrios", founderKey: "demitrios", shareBps: 5000, amountMinor: 8_050_000, status: "approved", latestWithdrawal: null },
      ],
    },
    policy: {
      status: "approved",
      active: true,
      retentionBps: 3000,
      disbursementDay: 5,
      shares: FOUNDER_DEFINITIONS.map((share) => ({ ...share })),
    },
    beneficiaries: {
      mohammed: { status: "approved", method: "mpesa" },
      demitrios: { status: "approved", method: "mpesa" },
    },
    companyCashMinor: 20_000_000,
    env: { autoEnabled: true, livePayoutsEnabled: true, payoutsPaused: false },
    ...overrides,
  };
}

describe("founder disbursement planner", () => {
  it("pays both founders on day 5 when every gate is open", () => {
    const plan = planFounderDisbursement(basePlan());
    expect(plan.status).toBe("ready");
    expect(plan.reason).toBe("READY_FOR_PAYMENT");
    expect(plan.actions.map((action) => [action.founderKey, action.action, action.amountMinor])).toEqual([
      ["mohammed", "pay", 8_050_000],
      ["demitrios", "pay", 8_050_000],
    ]);
  });

  it("pays neither and explains why when there is no distributable profit", () => {
    const input = basePlan();
    input.settlement.eligibleProfitMinor = 0;
    input.settlement.distributableMinor = 0;
    input.settlement.retainedMinor = 0;
    input.settlement.distributions = [];
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("no_distributable_profit");
    expect(plan.reason).toBe("NO_DISTRIBUTABLE_PROFIT");
    expect(plan.explanation).toMatch(/no distributable profit/i);
    expect(plan.actions.every((action) => action.action !== "pay" && action.action !== "retry")).toBe(true);
  });

  it("waits for approval when the month is closed but not approved", () => {
    const input = basePlan();
    input.settlement.status = "closed";
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("waiting");
    expect(plan.reason).toBe("WAITING_FOR_APPROVAL");
    expect(plan.actions.every((action) => action.action === "hold")).toBe(true);
  });

  it("does not call a closed settlement with profit and no distribution rows no distributable profit", () => {
    const input = basePlan();
    input.settlement.status = "closed";
    input.settlement.distributions = [];
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("waiting");
    expect(plan.reason).toBe("WAITING_FOR_APPROVAL");
  });

  it("blocks when the policy is missing, not active, or not matching the statement", () => {
    expect(planFounderDisbursement(basePlan({ policy: null })).reason).toBe("FOUNDER_POLICY_NOT_APPROVED");
    const inactive = basePlan();
    inactive.policy!.active = false;
    expect(planFounderDisbursement(inactive).reason).toBe("FOUNDER_POLICY_NOT_APPROVED");
    const mismatch = basePlan();
    mismatch.settlement.retentionBps = 4000;
    expect(planFounderDisbursement(mismatch).reason).toBe("STATEMENT_MISMATCH");
  });

  it("blocks until provider funds are verified", () => {
    const input = basePlan();
    input.settlement.providerFundsVerified = false;
    expect(planFounderDisbursement(input).reason).toBe("PROVIDER_FUNDS_UNVERIFIED");
  });

  it("waits before the disbursement day", () => {
    const plan = planFounderDisbursement(basePlan({ now: new Date("2026-12-04T09:00:00+03:00") }));
    expect(plan.status).toBe("waiting");
    expect(plan.reason).toBe("WAITING_FOR_DISBURSEMENT_DAY");
  });

  it("blocks without enough cleared funds or when a payout gate is closed", () => {
    expect(planFounderDisbursement(basePlan({ companyCashMinor: 1_000 })).reason).toBe("INSUFFICIENT_CLEARED_FUNDS");
    const env = basePlan();
    env.env.autoEnabled = false;
    expect(planFounderDisbursement(env).reason).toBe("AUTO_DISBURSEMENTS_DISABLED");
    const live = basePlan();
    live.env.livePayoutsEnabled = false;
    expect(planFounderDisbursement(live).reason).toBe("LIVE_PAYOUTS_DISABLED");
    const paused = basePlan();
    paused.env.payoutsPaused = true;
    expect(planFounderDisbursement(paused).reason).toBe("PAYOUTS_PAUSED");
  });

  it("blocks only the founder whose beneficiary is missing or bank-only", () => {
    const missing = planFounderDisbursement(basePlan({ beneficiaries: { demitrios: { status: "approved", method: "mpesa" } } }));
    expect(missing.status).toBe("partially_ready");
    expect(missing.actions.find((action) => action.founderKey === "mohammed")).toMatchObject({ action: "blocked", reason: "BENEFICIARY_NOT_APPROVED" });
    expect(missing.actions.find((action) => action.founderKey === "demitrios")).toMatchObject({ action: "pay" });

    const bank = planFounderDisbursement(basePlan({
      beneficiaries: {
        mohammed: { status: "approved", method: "mpesa" },
        demitrios: { status: "approved", method: "bank" },
      },
    }));
    expect(bank.status).toBe("partially_ready");
    expect(bank.actions.find((action) => action.founderKey === "demitrios")).toMatchObject({ action: "blocked", reason: "BANK_TRANSFER_NOT_CONFIGURED" });
    expect(bank.actions.find((action) => action.founderKey === "mohammed")).toMatchObject({ action: "pay" });

    const approvedBank = basePlan({
      beneficiaries: {
        mohammed: { status: "approved", method: "mpesa" },
        demitrios: { status: "approved", method: "bank" },
      },
      env: { autoEnabled: true, livePayoutsEnabled: true, payoutsPaused: false, bankPayoutsEnabled: true },
    });
    const bankReady = planFounderDisbursement(approvedBank);
    expect(bankReady.actions.find((action) => action.founderKey === "demitrios")).toMatchObject({ action: "pay", reason: "APPROVED_AND_DUE" });
  });

  it("retries only the failed founder when the other was paid", () => {
    const input = basePlan();
    input.settlement.distributions[0] = {
      ...input.settlement.distributions[0], status: "paid",
      latestWithdrawal: { status: "succeeded", reference: "WD-OK" },
    };
    input.settlement.distributions[1] = {
      ...input.settlement.distributions[1], status: "failed", retryCount: 1,
      latestWithdrawal: { status: "failed", reference: "WD-FAIL" },
    };
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("ready");
    expect(plan.actions).toEqual([
      expect.objectContaining({ founderKey: "mohammed", action: "skip_paid", reason: "ALREADY_PAID" }),
      expect.objectContaining({ founderKey: "demitrios", action: "retry", reason: "RETRY_AFTER_FAILURE" }),
    ]);
  });

  it("holds a delayed or in-flight payout and never resends it", () => {
    const input = basePlan();
    input.settlement.distributions[0] = {
      ...input.settlement.distributions[0], status: "submitted",
      latestWithdrawal: { status: "processing", reference: "WD-PROC" },
    };
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("ready");
    expect(plan.actions[0]).toMatchObject({ founderKey: "mohammed", action: "hold", reason: "PAYOUT_IN_FLIGHT" });
    expect(plan.actions[1]).toMatchObject({ founderKey: "demitrios", action: "pay" });

    input.settlement.distributions[1] = {
      ...input.settlement.distributions[1], status: "submitted",
      latestWithdrawal: { status: "unknown", reference: "WD-UNKNOWN" },
    };
    input.settlement.distributions[0].latestWithdrawal = { status: "succeeded", reference: "WD-OK" };
    input.settlement.distributions[0].status = "paid";
    const delayed = planFounderDisbursement(input);
    expect(delayed.status).toBe("in_progress");
    expect(delayed.actions.every((action) => action.action !== "pay" && action.action !== "retry")).toBe(true);
  });

  it("does nothing when both founders are already paid (duplicate run safe)", () => {
    const input = basePlan();
    for (const distribution of input.settlement.distributions) {
      distribution.status = "paid";
      distribution.latestWithdrawal = { status: "succeeded", reference: "WD-DONE" };
    }
    const plan = planFounderDisbursement(input);
    expect(plan.status).toBe("paid");
    expect(plan.reason).toBe("BOTH_FOUNDERS_PAID");
    expect(plan.actions.every((action) => action.action === "skip_paid")).toBe(true);
  });
});
