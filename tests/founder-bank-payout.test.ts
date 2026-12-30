import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ audit: vi.fn() }));

vi.mock("@/lib/db", async () => {
  const { createFinanceDb } = await import("./helpers/fake-finance-db");
  return { db: createFinanceDb() };
});
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { db } from "@/lib/db";
import {
  bankPayoutReadiness,
  resolveBankPayoutConfig,
  submitBankPayout,
  type BankPayoutConfig,
} from "@/lib/finance/bank-payout";
import { payDistribution } from "@/lib/finance/settlement";
import type { FinanceDb } from "./helpers/fake-finance-db";

const store = db as unknown as FinanceDb;

const beneficiary = {
  founderKey: "mohammed",
  name: "Mohammed",
  method: "bank",
  phone: null,
  bankName: "Equity Bank",
  bankCode: "068",
  accountName: "Mohammed Founder",
  accountNumber: "1234567890",
  status: "approved",
  version: 1,
  requestedBy: "admin1@mireli.co.ke",
  approvedBy: "admin2@mireli.co.ke",
  secondApproverId: "admin1@mireli.co.ke",
  approvedAt: new Date("2026-12-29T09:00:00+03:00"),
  updatedAt: new Date("2026-12-29T09:00:00+03:00"),
};

const distribution = {
  id: "dist-m",
  settlementId: "settlement-1",
  ownerName: "Mohammed",
  founderKey: "mohammed",
  shareBps: 5000,
  amountMinor: 8_050_000,
  status: "approved",
  payoutPhone: null,
  approvedBy: "admin2@mireli.co.ke",
  approvedAt: new Date("2026-12-29T09:00:00+03:00"),
  secondApproverId: "admin1@mireli.co.ke",
  withdrawalId: null,
  retryCount: 0,
  paidAt: null,
  failureReason: null,
  createdAt: new Date("2026-12-01T00:00:00+03:00"),
  settlement: { period: "2026-11", providerFundsVerified: true },
};

const actor = { id: "system", name: "Monthly settlement engine", identifier: "system" };

function liveConfig(overrides: Record<string, string | undefined> = {}) {
  const env = {
    MIRELI_BANK_PAYOUT_MODE: "live",
    MIRELI_BANK_PAYOUT_PROVIDER: "business_one",
    MIRELI_BANK_PAYOUTS_ENABLED: "true",
    MIRELI_BANK_PAYOUT_RULES_APPROVED: "true",
    MPESA_LIVE_PAYOUTS_ENABLED: "true",
    MIRELI_BANK_PAYOUT_API_URL: "https://bank.example/api/payouts",
    MIRELI_BANK_PAYOUT_API_KEY: "test-key",
    MIRELI_BANK_PAYOUT_ACCOUNT_ID: "acct-1",
    NODE_ENV: "production",
    ...overrides,
  } as NodeJS.ProcessEnv;
  return resolveBankPayoutConfig(env, { localDemo: false });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.__reset({ founderDistribution: distribution, beneficiary });
  mocks.audit.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe("approved bank / Business One payout adapter gates", () => {
  it("keeps live payouts disabled until credentials and rules are all approved", () => {
    expect(bankPayoutReadiness(liveConfig())).toEqual({ ready: true, reason: "Live bank payout adapter is ready." });
    expect(bankPayoutReadiness(liveConfig({ MIRELI_BANK_PAYOUTS_ENABLED: "false" })).ready).toBe(false);
    expect(bankPayoutReadiness(liveConfig({ MIRELI_BANK_PAYOUT_RULES_APPROVED: "false" })).ready).toBe(false);
    expect(bankPayoutReadiness(liveConfig({ MPESA_LIVE_PAYOUTS_ENABLED: "false" })).ready).toBe(false);
    expect(bankPayoutReadiness(liveConfig({ MIRELI_BANK_PAYOUT_API_URL: "http://bank.example" })).ready).toBe(false);
    expect(bankPayoutReadiness(liveConfig({ MIRELI_BANK_PAYOUT_API_KEY: undefined })).ready).toBe(false);
  });

  it("succeeds in sandbox without calling any network provider", async () => {
    const fetchImpl = vi.fn();
    const config: BankPayoutConfig = {
      mode: "sandbox",
      provider: "business_one",
      apiUrl: null,
      apiKey: null,
      accountId: null,
      payoutsEnabled: false,
      rulesApproved: false,
      livePayoutsEnabled: false,
      sandboxAllowed: true,
    };
    const result = await submitBankPayout(
      { reference: "WD-SANDBOX1", founderKey: "mohammed", amountMinor: 8_050_000, beneficiary },
      { config, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(result.state).toBe("succeeded");
    expect(result.receipt).toMatch(/^SIMBANK[A-F0-9]{8}$/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a sandbox request outside demo or tests", () => {
    const config = resolveBankPayoutConfig(
      { MIRELI_BANK_PAYOUT_MODE: "sandbox", MIRELI_BANK_PAYOUT_PROVIDER: "business_one", NODE_ENV: "production" } as NodeJS.ProcessEnv,
      { localDemo: false },
    );
    expect(bankPayoutReadiness(config).ready).toBe(false);
  });
});

describe("founder bank payout lifecycle (sandbox)", () => {
  it("does not let driver payout approval authorize a founder M-Pesa payout", async () => {
    store.__reset({ founderDistribution: distribution, beneficiary: { ...beneficiary, method: "mpesa", phone: "+254712345678" } });
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MIRELI_DEMO_MODE", "false");
    vi.stubEnv("MPESA_MODE", "live");
    vi.stubEnv("MPESA_ENVIRONMENT", "production");
    vi.stubEnv("MPESA_CONSUMER_KEY", "fake-test-key");
    vi.stubEnv("MPESA_CONSUMER_SECRET", "fake-test-secret");
    vi.stubEnv("MPESA_SHORTCODE", "7106604");
    vi.stubEnv("MPESA_PASSKEY", "fake-test-passkey");
    vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "true");
    vi.stubEnv("MIRELI_FOUNDER_MPESA_PAYOUTS_ENABLED", "false");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(payDistribution("dist-m", {}, actor)).rejects.toMatchObject({ code: "FOUNDER_PAYOUTS_DISABLED" });
    expect(store.__withdrawals()).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it("pays an approved bank beneficiary in sandbox and records the ledger and receipt", async () => {
    vi.stubEnv("MIRELI_BANK_PAYOUT_MODE", "sandbox");
    vi.stubEnv("MIRELI_BANK_PAYOUT_PROVIDER", "business_one");
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const paid = await payDistribution("dist-m", {}, actor);

    expect(paid.duplicate).toBe(false);
    expect(paid.status).toBe("succeeded");
    expect(paid.withdrawalReference).toMatch(/^WD-/);
    const rows = store.__founderDistributions();
    expect(rows[0]).toMatchObject({ status: "paid" });
    expect(rows[0].paidAt).toBeInstanceOf(Date);
    expect(store.__withdrawals()[0].status).toBe("succeeded");
    expect(store.__withdrawals()[0].destinationPhone).toMatch(/^BANK-068-/);
    expect(store.__attempts()[0].receipt).toMatch(/^SIMBANK/);
    expect(store.__journals().map((entry) => entry.kind)).toEqual(expect.arrayContaining(["distribution", "disbursement"]));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("refuses to reserve or send when live bank payouts are not fully approved", async () => {
    vi.stubEnv("MIRELI_BANK_PAYOUT_MODE", "live");
    vi.stubEnv("MIRELI_BANK_PAYOUT_PROVIDER", "business_one");
    vi.stubEnv("MIRELI_BANK_PAYOUTS_ENABLED", "false");
    vi.stubEnv("MIRELI_BANK_PAYOUT_RULES_APPROVED", "false");
    vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "false");

    await expect(payDistribution("dist-m", {}, actor)).rejects.toMatchObject({ code: "BANK_TRANSFER_NOT_CONFIGURED" });
    expect(store.__withdrawals()).toHaveLength(0);
    expect(store.__founderDistributions()[0]).toMatchObject({ status: "approved", withdrawalId: null });
  });
});
