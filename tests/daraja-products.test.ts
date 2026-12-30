/**
 * Daraja product approval + new approved product clients.
 * Every provider call here is in mock mode or refused before any HTTP request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformConfigFindUnique: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { platformConfig: { findUnique: mocks.platformConfigFindUnique } } }));

import {
  accountBalance,
  b2c,
  b2cProductApproved,
  darajaProductStatus,
  DEFAULT_APPROVED_PRODUCTS,
  generateDynamicQr,
  isDarajaProductApproved,
  pullTransactions,
  registerC2bUrls,
  resolveDaraja,
} from "@/lib/daraja";

function stubLiveCreds(extra: Record<string, string> = {}) {
  const env: Record<string, string> = {
    SESSION_SECRET: "mireli-test-secret-that-is-long-enough-123456",
    NODE_ENV: "production",
    VERCEL: "",
    MIRELI_DEMO_MODE: "false",
    MIRELI_ALLOW_UNSAFE_DEMO: "",
    MPESA_MODE: "",
    MPESA_ENVIRONMENT: "production",
    MPESA_CONSUMER_KEY: "test-consumer-key",
    MPESA_CONSUMER_SECRET: "test-consumer-secret",
    MPESA_SHORTCODE: "7106604",
    MPESA_PASSKEY: "test-passkey",
    MPESA_CALLBACK_BASE_URL: "https://mireli.example",
    MPESA_INITIATOR_NAME: "payout-initiator",
    MPESA_SECURITY_CREDENTIAL: "test-encrypted-credential",
    MPESA_B2C_SHORTCODE: "7106604",
    MPESA_APPROVED_PRODUCTS: "",
    MPESA_B2C_PRODUCT_APPROVED: "",
    MPESA_LIVE_PAYOUTS_ENABLED: "",
    ...extra,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformConfigFindUnique.mockResolvedValue(null);
});

describe("Daraja product approval list", () => {
  it("includes the six approved collection/reporting products and excludes B2C/reversal by default", () => {
    expect([...DEFAULT_APPROVED_PRODUCTS]).toEqual([
      "stk_push",
      "c2b",
      "dynamic_qr",
      "transaction_status",
      "account_balance",
      "pull_transactions",
    ]);
    vi.stubEnv("MPESA_APPROVED_PRODUCTS", "");
    vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "");
    expect(isDarajaProductApproved("stk_push")).toBe(true);
    expect(isDarajaProductApproved("dynamic_qr")).toBe(true);
    expect(isDarajaProductApproved("pull_transactions")).toBe(true);
    expect(isDarajaProductApproved("b2c")).toBe(false);
    expect(isDarajaProductApproved("reversal")).toBe(false);
    expect(b2cProductApproved()).toBe(false);
  });

  it("only approves B2C when explicitly flagged", () => {
    vi.stubEnv("MPESA_APPROVED_PRODUCTS", "");
    vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "true");
    expect(b2cProductApproved()).toBe(true);
    vi.stubEnv("MPESA_B2C_PRODUCT_APPROVED", "");
    vi.stubEnv("MPESA_APPROVED_PRODUCTS", "b2c,stk_push");
    expect(b2cProductApproved()).toBe(true);
    expect(isDarajaProductApproved("dynamic_qr")).toBe(false);
  });
});

describe("Daraja product readiness table", () => {
  it("marks collections ready in live mode but keeps B2C and reversal not ready by default", async () => {
    stubLiveCreds();
    const creds = await resolveDaraja();
    expect(creds.mode).toBe("live");
    const status = Object.fromEntries(darajaProductStatus(creds).map((row) => [row.product, row]));
    for (const product of DEFAULT_APPROVED_PRODUCTS) {
      expect(status[product].ready).toBe(true);
    }
    expect(status.b2c.ready).toBe(false);
    expect(status.b2c.approved).toBe(false);
    expect(status.reversal.ready).toBe(false);
    expect(status.reversal.note).toMatch(/intentionally disabled/i);
  });

  it("never marks the initiator-dependent products ready without an initiator", async () => {
    stubLiveCreds({ MPESA_INITIATOR_NAME: "", MPESA_SECURITY_CREDENTIAL: "" });
    const creds = await resolveDaraja();
    const status = Object.fromEntries(darajaProductStatus(creds).map((row) => [row.product, row]));
    expect(status.stk_push.ready).toBe(true);
    expect(status.transaction_status.ready).toBe(false);
    expect(status.account_balance.ready).toBe(false);
    expect(status.pull_transactions.ready).toBe(false);
  });

  it("allows B2C readiness only with approval, live payouts flag and credentials", async () => {
    stubLiveCreds({ MPESA_B2C_PRODUCT_APPROVED: "true" });
    let status = Object.fromEntries(darajaProductStatus(await resolveDaraja()).map((row) => [row.product, row]));
    expect(status.b2c.approved).toBe(true);
    expect(status.b2c.ready).toBe(false); // MPESA_LIVE_PAYOUTS_ENABLED still off
    stubLiveCreds({ MPESA_B2C_PRODUCT_APPROVED: "true", MPESA_LIVE_PAYOUTS_ENABLED: "true" });
    status = Object.fromEntries(darajaProductStatus(await resolveDaraja()).map((row) => [row.product, row]));
    expect(status.b2c.ready).toBe(true);
  });
});

describe("new approved product clients — mock mode only", () => {
  beforeEach(() => {
    stubLiveCreds({});
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MIRELI_DEMO_MODE", "true");
    vi.stubEnv("MPESA_MODE", "mock");
  });

  it("simulates QR, C2B registration, balance and pull-transactions without any HTTP call", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const qr = await generateDynamicQr({ amount: 760, refNo: "CR-ABC12345" });
    expect(qr).toMatchObject({ ok: true, mode: "mock", responseCode: "0" });
    expect(qr.qrData).toContain("SIM-QR");

    await expect(registerC2bUrls()).resolves.toMatchObject({ ok: true, mode: "mock" });
    await expect(accountBalance()).resolves.toMatchObject({ ok: true, mode: "mock", pending: false });
    await expect(pullTransactions({
      startDate: "2026-12-01 00:00:00",
      endDate: "2026-12-31 23:59:59",
    })).resolves.toMatchObject({ ok: true, mode: "mock", pending: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a product that is not on the approved list before calling the provider", async () => {
    vi.stubEnv("MPESA_APPROVED_PRODUCTS", "stk_push");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(generateDynamicQr({ amount: 760, refNo: "CR-ABC12345" })).resolves.toMatchObject({
      ok: false,
      responseCode: "PRODUCT_NOT_APPROVED",
    });
    await expect(registerC2bUrls()).resolves.toMatchObject({ ok: false, responseCode: "PRODUCT_NOT_APPROVED" });
    await expect(accountBalance()).resolves.toMatchObject({ ok: false, responseCode: "PRODUCT_NOT_APPROVED" });
    await expect(pullTransactions({
      startDate: "2026-12-01 00:00:00",
      endDate: "2026-12-31 23:59:59",
    })).resolves.toMatchObject({ ok: false, responseCode: "PRODUCT_NOT_APPROVED" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses live B2C before any HTTP request until B2C is explicitly approved", async () => {
    stubLiveCreds({ MPESA_APPROVED_PRODUCTS: "", MPESA_B2C_PRODUCT_APPROVED: "" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const blocked = await b2c({
      receiverPhone: "254712345678",
      amount: 1000,
      resultUrl: "https://mireli.example/api/pay/mpesa/b2c/result",
      timeoutUrl: "https://mireli.example/api/pay/mpesa/timeout",
      originatorId: "MR-TEST-1",
    });
    expect(blocked).toMatchObject({ resultCode: "B2C_NOT_APPROVED" });
    expect(blocked.resultDesc).toMatch(/No money was sent/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("validates QR input and pull-transaction date formats", async () => {
    await expect(generateDynamicQr({ amount: 0, refNo: "CR-ABC12345" })).resolves.toMatchObject({ ok: false, responseCode: "400" });
    await expect(generateDynamicQr({ amount: 760, refNo: "" })).resolves.toMatchObject({ ok: false, responseCode: "400" });
    await expect(pullTransactions({ startDate: "2026-12-01", endDate: "2026-12-31" })).resolves.toMatchObject({
      ok: false,
      responseCode: "400",
    });
  });
});
