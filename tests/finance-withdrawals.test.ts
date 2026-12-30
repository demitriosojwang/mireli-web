import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const mocks = vi.hoisted(() => ({
  b2c: vi.fn(),
  resolveDaraja: vi.fn(),
  driverPayoutProviderReady: vi.fn(),
  callbackUrls: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", async () => {
  const { createFinanceDb } = await import("./helpers/fake-finance-db");
  return { db: createFinanceDb() };
});
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/runtime-mode", () => ({ isLocalDemoEnabled: () => false }));
vi.mock("@/lib/daraja", () => ({
  RESULT_CODES: { SUCCESS: "0", TIMEOUT: "1007" },
  resolveDaraja: mocks.resolveDaraja,
  driverPayoutProviderReady: mocks.driverPayoutProviderReady,
  callbackUrls: mocks.callbackUrls,
  b2c: mocks.b2c,
}));

import { db } from "@/lib/db";
import {
  driverWithdrawal,
  driverWithdrawals,
  requestWithdrawal,
  settleWithdrawalCallback,
} from "@/lib/finance/withdrawals";
import type { FinanceDb } from "./helpers/fake-finance-db";

const store = db as unknown as FinanceDb;

function accepted(originatorId = `MR-${randomBytes(8).toString("hex")}`) {
  return { resultCode: "ACCEPTED", resultDesc: "Accepted", conversationId: "conv-1", originatorId };
}

function capabilityFromCall(index = 0): string {
  const url = new URL(mocks.b2c.mock.calls[index][0].resultUrl as string);
  const match = url.pathname.match(/\/withdrawal-result\/([a-f0-9]{64})$/);
  if (!match) throw new Error("no capability in result URL");
  return match[1];
}

function successResult(overrides: Record<string, unknown> = {}) {
  return {
    ResultCode: 0,
    ResultType: 0,
    ConversationID: "conv-1",
    OriginatorConversationID: store.__attempts()[0].originatorId,
    TransactionID: "QWE1234567",
    ResultParameters: {
      ResultParameter: [
        { Key: "TransactionAmount", Value: 2000 },
        { Key: "ReceiverPartyPublicName", Value: "254712345678 - John Doe" },
      ],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.__reset();
  vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "true");
  vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "true");
  mocks.resolveDaraja.mockResolvedValue({ mode: "live", callbackBaseUrl: "https://mireli.example" });
  mocks.driverPayoutProviderReady.mockReturnValue(true);
  mocks.callbackUrls.mockReturnValue({
    b2cResult: "https://mireli.example/api/pay/mpesa/b2c/result?mireli_token=token",
  });
  mocks.audit.mockResolvedValue(undefined);
});

afterEach(() => vi.unstubAllEnvs());

describe("driver withdrawal lifecycle", () => {
  it("reserves funds before submitting and finalizes only on a verified result", async () => {
    mocks.b2c.mockResolvedValue(accepted());

    const requested = await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000001" });

    expect(requested.duplicate).toBe(false);
    expect(requested.withdrawal.status).toBe("processing");
    expect(store.__wallet()).toMatchObject({ availableMinor: 300_000, reservedMinor: 200_000 });
    // Reserved, but nothing has been recorded as paid yet.
    expect(store.__journals().some((entry) => entry.kind === "withdrawal_settlement")).toBe(false);

    const result = await settleWithdrawalCallback(capabilityFromCall(), successResult());

    expect(result).toEqual({ duplicate: false, state: "succeeded" });
    expect(store.__wallet()).toMatchObject({ availableMinor: 300_000, reservedMinor: 0 });
    expect(store.__withdrawals()[0].status).toBe("succeeded");
    expect(store.__withdrawals()[0].settledAt).toBeInstanceOf(Date);
    expect(store.__attempts()[0].receipt).toBe("QWE1234567");
    for (const journal of store.__journals()) {
      const debits = journal.postings.filter((p: any) => p.direction === "debit").reduce((s: number, p: any) => s + p.amountMinor, 0);
      const credits = journal.postings.filter((p: any) => p.direction === "credit").reduce((s: number, p: any) => s + p.amountMinor, 0);
      expect(debits).toBe(credits);
    }
  });

  it("never pays twice for a duplicated callback", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000002" });
    const capability = capabilityFromCall();
    await settleWithdrawalCallback(capability, successResult());
    const journals = store.__journals().length;

    const duplicate = await settleWithdrawalCallback(capability, successResult());

    expect(duplicate.duplicate).toBe(true);
    expect(store.__wallet()).toMatchObject({ availableMinor: 300_000, reservedMinor: 0 });
    expect(store.__journals().length).toBe(journals);
    expect(store.__withdrawals()).toHaveLength(1);
  });

  it("releases the reservation on a definitive provider failure", async () => {
    mocks.b2c.mockResolvedValue({ resultCode: "2001", resultDesc: "Declined", settled: false });

    const requested = await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000003" });

    expect(requested.withdrawal.status).toBe("failed");
    expect(store.__wallet()).toMatchObject({ availableMinor: 500_000, reservedMinor: 0 });
  });

  it("keeps the reservation when the provider outcome is unknown", async () => {
    mocks.b2c.mockRejectedValue(new Error("socket hang up"));

    const requested = await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000004" });

    expect(requested.withdrawal.status).toBe("unknown");
    expect(store.__wallet()).toMatchObject({ availableMinor: 300_000, reservedMinor: 200_000 });
    expect(store.__journals().some((entry) => entry.kind === "reversal")).toBe(false);

    // A later verified result reconciles the same attempt; the driver is paid once.
    const reconciled = await settleWithdrawalCallback(capabilityFromCall(), successResult());
    expect(reconciled.state).toBe("succeeded");
    expect(store.__withdrawals()[0].status).toBe("succeeded");
  });

  it("returns the original withdrawal for a repeated idempotency key", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    const first = await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000005" });
    const second = await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000005" });

    expect(second.duplicate).toBe(true);
    expect(second.withdrawal.reference).toBe(first.withdrawal.reference);
    expect(store.__withdrawals()).toHaveLength(1);
    expect(store.__journals()).toHaveLength(1);
  });

  it("rejects a withdrawal larger than the available balance", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 600_000, clientRequestId: "req-00000006" }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_BALANCE" });
    expect(store.__withdrawals()).toHaveLength(0);
    expect(store.__wallet().availableMinor).toBe(500_000);
  });

  it("enforces the daily count limit", async () => {
    store.__reset({ config: { withdrawalDailyCount: 1 } });
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000007" });
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000008" }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_LIMIT" });
  });

  it("enforces the daily amount limit", async () => {
    store.__reset({ config: { withdrawalDailyLimitMinor: 150_000 } });
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000009" });
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000010" }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_LIMIT" });
  });

  it("refuses a destination that has not been approved", async () => {
    store.__reset({ driver: { payoutDestination: { id: "dest-1", phone: "254712345678", status: "pending", version: 1 } } });
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000011" }),
    ).rejects.toMatchObject({ code: "BENEFICIARY_NOT_APPROVED" });
  });

  it("refuses a destination that differs from the verified number", async () => {
    store.__reset({ driver: { mpesaNumber: "254799999999" } });
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000012" }),
    ).rejects.toMatchObject({ code: "BENEFICIARY_NOT_APPROVED" });
  });

  it("refuses withdrawals while payouts are paused", async () => {
    store.__reset({ config: { payoutsPaused: true } });
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000013" }),
    ).rejects.toMatchObject({ code: "PAYOUTS_PAUSED" });
    expect(store.__wallet().availableMinor).toBe(500_000);
  });

  it("refuses to reserve funds when live payouts are not enabled", async () => {
    vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "false");
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000014" }),
    ).rejects.toMatchObject({ code: "LIVE_PAYOUTS_DISABLED" });
    expect(store.__withdrawals()).toHaveLength(0);
  });

  it("does not reserve funds when the production initiator is not ready", async () => {
    mocks.driverPayoutProviderReady.mockReturnValue(false);
    await expect(requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-credential-not-ready" })).rejects.toMatchObject({ code: "PAYOUT_NOT_READY" });
    expect(store.__withdrawals()).toHaveLength(0);
    expect(store.__wallet().availableMinor).toBe(500_000);
    expect(mocks.b2c).not.toHaveBeenCalled();
  });

  it("refuses to reserve funds until B2C is explicitly approved for the app", async () => {
    vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "false");
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000022" }),
    ).rejects.toMatchObject({ code: "B2C_NOT_APPROVED" });
    expect(store.__withdrawals()).toHaveLength(0);
    expect(store.__wallet().availableMinor).toBe(500_000);
  });

  it("rejects amounts that are not whole shillings", async () => {
    await expect(
      requestWithdrawal("driver-1", { amountMinor: 100_050, clientRequestId: "req-00000015" }),
    ).rejects.toMatchObject({ code: "INVALID_AMOUNT" });
  });

  it("rejects a callback whose correlation does not match the attempt", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000016" });
    await expect(
      settleWithdrawalCallback(capabilityFromCall(), successResult({ OriginatorConversationID: "MR-someone-else" })),
    ).rejects.toMatchObject({ code: "RESULT_MISMATCH" });
    expect(store.__withdrawals()[0].status).toBe("processing");
  });

  it("rejects a success callback whose amount does not match the payout", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000017" });
    await expect(
      settleWithdrawalCallback(
        capabilityFromCall(),
        successResult({
          ResultParameters: { ResultParameter: [{ Key: "TransactionAmount", Value: 1 }, { Key: "ReceiverPartyPublicName", Value: "254712345678" }] },
        }),
      ),
    ).rejects.toMatchObject({ code: "RESULT_MISMATCH" });
    expect(store.__wallet()).toMatchObject({ reservedMinor: 200_000 });
  });

  it("keeps an unknown outcome reserved on a provider timeout callback", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 200_000, clientRequestId: "req-00000018" });
    const result = await settleWithdrawalCallback(capabilityFromCall(), {}, true);
    expect(result.state).toBe("unknown");
    expect(store.__wallet()).toMatchObject({ availableMinor: 300_000, reservedMinor: 200_000 });
    expect(store.__withdrawals()[0].status).toBe("unknown");
  });
});

describe("driver isolation", () => {
  it("never returns another driver's withdrawal", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    const created = await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000019" });
    await expect(driverWithdrawal("driver-2", created.withdrawal.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects a pagination cursor that belongs to another driver", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    const created = await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000020" });
    await expect(
      driverWithdrawals("driver-2", new URL(`https://app.mireli.test/api/v1/driver/wallet/withdrawals?cursor=${created.withdrawal.id}`)),
    ).rejects.toMatchObject({ code: "INVALID_CURSOR" });
  });

  it("lists only the caller's withdrawals", async () => {
    mocks.b2c.mockResolvedValue(accepted());
    await requestWithdrawal("driver-1", { amountMinor: 100_000, clientRequestId: "req-00000021" });
    const page = await driverWithdrawals("driver-1", new URL("https://app.mireli.test/api/v1/driver/wallet/withdrawals"));
    expect(page.withdrawals).toHaveLength(1);
    expect(page.withdrawals[0].destinationMasked).not.toBe("254712345678");
  });
});
