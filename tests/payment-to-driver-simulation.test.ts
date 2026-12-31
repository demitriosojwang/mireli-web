/**
 * LOCAL SIMULATION ONLY. The real payment, completion and withdrawal engines
 * run against in-memory stand-ins; the wallet balance is handed from the City
 * Ride fixture to the withdrawal fixture. Never connects to a database or
 * provider. Does not prove real PostgreSQL atomicity or Safaricom delivery.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCityRideSimulationDb } from "./helpers/city-ride-simulation-db";
import { createFinanceDb } from "./helpers/fake-finance-db";

const mocks = vi.hoisted(() => ({
  activeDb: {} as Record<string, unknown>,
  stkPush: vi.fn(),
  queryStkResult: vi.fn(),
  b2c: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: new Proxy({}, { get: (_target, key) => mocks.activeDb[String(key)] }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/session", () => ({
  normalizePhone: (value: string) => value === "0712345678" ? "254712345678" : null,
}));
vi.mock("@/lib/driver/eligibility", () => ({
  evaluateDriverApplication: () => ({ eligible: true }),
}));
vi.mock("@/lib/runtime-mode", () => ({ isLocalDemoEnabled: () => false }));
vi.mock("@/lib/daraja", () => ({
  PAYMENT_INTENT_PREFIX: "mireli-intent:",
  isPaymentIntentId: (value: string) => value.startsWith("mireli-intent:"),
  RESULT_CODES: { SUCCESS: "0", CANCELLED: "1032", TIMEOUT: "1007" },
  stkPush: mocks.stkPush,
  queryStkResult: mocks.queryStkResult,
  b2c: mocks.b2c,
  resolveDaraja: async () => ({ mode: "live", callbackBaseUrl: "https://mireli.example" }),
  driverPayoutProviderReady: () => true,
  callbackUrls: () => ({ b2cResult: "https://mireli.example/result?mireli_token=simulation" }),
}));

import { startCityRidePayment, verifyCityRidePayment } from "@/lib/city-rides/payment";
import { driverCityRideCommand } from "@/lib/city-rides/driver";
import { requestWithdrawal, settleWithdrawalCallback } from "@/lib/finance/withdrawals";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("Full fare-to-withdrawal lifecycle (SIMULATION ONLY)", () => {
  it("collects KSh 760, earns KSh 700, withdraws KSh 500 once, retains KSh 200", async () => {
    const network = vi.fn(() => { throw new Error("Network is prohibited in this simulation"); });
    vi.stubGlobal("fetch", network);
    const ride = createCityRideSimulationDb();
    const finance = createFinanceDb();
    ride.reset({ driver: { id: "driver-1" } });
    finance.__reset({ availableMinor: 0 });
    mocks.activeDb = ride.db;
    mocks.stkPush.mockResolvedValue({ ok: true, checkoutRequestId: "ws_CO_SIM_LIFECYCLE", merchantRequestId: "SIM-MERCHANT", responseCode: "0" });
    mocks.queryStkResult.mockResolvedValue({ resultCode: "0", resultDesc: "Simulated success", mpesaReceipt: "SIMCOLLECT01" });
    expect(ride.state.wallet).toBeNull();
    await expect(driverCityRideCommand("driver-1", "crb-sim", { action: "accept" })).rejects.toMatchObject({ code: "CITY_RIDE_CHANGED" });
    expect(await startCityRidePayment({ bookingId: "crb-sim", passengerId: "passenger-sim", phone: "0712345678" })).toMatchObject({ ok: true, amount: 76_000 });
    expect(await verifyCityRidePayment({ bookingId: "crb-sim", passengerId: "passenger-sim" })).toMatchObject({ ok: true, receipt: "SIMCOLLECT01" });
    expect(ride.state.wallet).toBeNull();
    await driverCityRideCommand("driver-1", "crb-sim", { action: "accept" });
    await driverCityRideCommand("driver-1", "crb-sim", { action: "start" });
    expect(ride.state.wallet).toBeNull();
    await driverCityRideCommand("driver-1", "crb-sim", { action: "complete" });
    expect(ride.state.wallet).toMatchObject({ driverId: "driver-1", availableMinor: 70_000, reservedMinor: 0 });
    expect(ride.state.journals).toHaveLength(2);
    expect(ride.state.journals.find(j => j.kind === "earnings")?.postings).toContainEqual({ accountId: "mireli_platform_fees_revenue", direction: "credit", amountMinor: 6_000, driverId: null });
    // Explicit seam between the two in-memory data adapters. No real wallet is seeded.
    finance.__reset({ availableMinor: ride.state.wallet!.availableMinor });
    mocks.activeDb = finance;
    vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "false");
    vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "true");
    await expect(requestWithdrawal("driver-1", { amountMinor: 50_000, clientRequestId: "sim-blocked-001" })).rejects.toMatchObject({ code: "LIVE_PAYOUTS_DISABLED" });
    expect(finance.__wallet()).toMatchObject({ availableMinor: 70_000, reservedMinor: 0 });
    // These flags affect this Vitest worker only. B2C remains a function mock.
    vi.stubEnv("MPESA_LIVE_PAYOUTS_ENABLED", "true");
    mocks.b2c.mockImplementation(async (args: { originatorId: string }) => ({ resultCode: "ACCEPTED", resultDesc: "Simulated acceptance", conversationId: "SIM-CONV", originatorId: args.originatorId }));
    const request = { amountMinor: 50_000, clientRequestId: "sim-withdraw-001" };
    const pending = await requestWithdrawal("driver-1", request);
    expect(pending.withdrawal.status).toBe("processing");
    expect(finance.__wallet()).toMatchObject({ availableMinor: 20_000, reservedMinor: 50_000 });
    expect(mocks.b2c).toHaveBeenCalledWith(expect.objectContaining({ amount: 500 }));
    expect((await requestWithdrawal("driver-1", request)).duplicate).toBe(true);
    expect(mocks.b2c).toHaveBeenCalledTimes(1);
    const capability = new URL(mocks.b2c.mock.calls[0][0].resultUrl).pathname.split("/").at(-1)!;
    const result = {
      ResultCode: 0, ResultType: 0, ConversationID: "SIM-CONV",
      OriginatorConversationID: finance.__attempts()[0].originatorId,
      TransactionID: "SIMPAYOUT01",
      ResultParameters: { ResultParameter: [
        { Key: "TransactionAmount", Value: 500 },
        { Key: "ReceiverPartyPublicName", Value: "254712345678 - Example Driver" },
      ] },
    };
    expect(await settleWithdrawalCallback(capability, result)).toMatchObject({ state: "succeeded" });
    expect(finance.__wallet()).toMatchObject({ availableMinor: 20_000, reservedMinor: 0 });
    expect((await settleWithdrawalCallback(capability, result)).duplicate).toBe(true);
    expect(finance.__withdrawals()).toHaveLength(1);
    expect(network).not.toHaveBeenCalled();
  });
});

