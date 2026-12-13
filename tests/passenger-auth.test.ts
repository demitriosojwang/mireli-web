import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rateUpsert: vi.fn(),
  challengeCreate: vi.fn(),
  challengeFindUnique: vi.fn(),
  challengeUpdateMany: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    driverRateLimit: { upsert: mocks.rateUpsert },
    driverAuthChallenge: {
      create: mocks.challengeCreate,
      findUnique: mocks.challengeFindUnique,
      updateMany: mocks.challengeUpdateMany,
    },
  },
}));

import { consumePassengerChallenge, requestPassengerChallenge, verifyPassengerChallenge } from "@/lib/passenger-auth";

const hash = (id: string, code: string) =>
  createHmac("sha256", process.env.DRIVER_AUTH_SECRET!).update(`${id}:${code}`).digest("hex");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("MIRELI_DEMO_MODE", "false");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("DRIVER_AUTH_SECRET", "a".repeat(48));
  vi.stubEnv("SESSION_SECRET", "b".repeat(48));
  vi.stubEnv("E302_CONNECT_BASE_URL", "https://connect.example.test");
  vi.stubEnv("E302_API_KEY", "e302_live_test");
  vi.stubEnv("BREVO_API_KEY", "test-key");
  vi.stubEnv("BREVO_SENDER_EMAIL", "login@example.com");
  mocks.rateUpsert.mockResolvedValue({ count: 1 });
  mocks.challengeCreate.mockImplementation(async ({ data }) => data);
  mocks.challengeUpdateMany.mockResolvedValue({ count: 1 });
  mocks.fetch.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/v1/otp/request")) {
      return {
        ok: true,
        json: async () => ({ ok: true, challengeId: "c".repeat(48), expiresAt: new Date(Date.now() + 300000).toISOString(), cooldownSeconds: 60, messageId: "msg-1" }),
      };
    }
    if (u.endsWith("/v1/otp/verify")) {
      return { ok: true, json: async () => ({ ok: true, verified: true, challengeId: "c".repeat(48), phone: "+254712345678", purpose: "login" }) };
    }
    return { ok: true, json: async () => ({ messageId: "mail-id" }) };
  });
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("passenger verification challenges", () => {
  it("asks error302 Connect to send the SMS code and never returns the code in production", async () => {
    const result = await requestPassengerChallenge("0712 345 678");
    const requestUrl = String(mocks.fetch.mock.calls[0][0]);
    const requestBody = JSON.parse(mocks.fetch.mock.calls[0][1].body as string);

    expect(result).not.toHaveProperty("demoCode");
    expect(result).toMatchObject({ challengeId: "c".repeat(48), cooldownSeconds: 60 });
    // The code never enters Mireli: no local challenge row is created for SMS.
    expect(mocks.challengeCreate).not.toHaveBeenCalled();
    expect(requestUrl.endsWith("/v1/otp/request")).toBe(true);
    expect(requestBody).toMatchObject({ phone: "+254712345678", purpose: "login", appName: "Mireli" });
    expect(JSON.stringify(requestBody)).not.toMatch(/\b\d{6}\b/);
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("sends passenger email codes through the configured mail provider", async () => {
    const result = await requestPassengerChallenge("Passenger@Example.com");
    const data = mocks.challengeCreate.mock.calls[0][0].data;
    const request = JSON.parse(mocks.fetch.mock.calls[0][1].body as string);

    expect(result).not.toHaveProperty("demoCode");
    expect(data).toMatchObject({ channel: "passenger_email", email: "passenger@example.com", phone: null });
    expect(request.subject).toBe("Your Mi-Reli verification code");
    expect(request.to).toEqual([{ email: "passenger@example.com" }]);
  });

  it("returns a demo code only in explicitly enabled local demo mode with no Connect key", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MIRELI_DEMO_MODE", "true");
    vi.stubEnv("VERCEL", "");
    // No Connect key in this environment: the beforeEach stubs are removed.
    vi.stubEnv("E302_CONNECT_BASE_URL", "");
    vi.stubEnv("E302_API_KEY", "");

    const result = await requestPassengerChallenge("0712345678");

    expect(result).toMatchObject({ simulation: true, demoCode: expect.stringMatching(/^\d{6}$/) });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("uses Connect even in local demo mode when a Connect key is configured", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MIRELI_DEMO_MODE", "true");
    vi.stubEnv("VERCEL", "");
    // beforeEach already stubs E302_CONNECT_BASE_URL + E302_API_KEY.

    const result = await requestPassengerChallenge("0712345678");

    expect(result).not.toHaveProperty("demoCode");
    expect(result).toMatchObject({ challengeId: "c".repeat(48), cooldownSeconds: 60 });
    expect(mocks.challengeCreate).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("rate limits requests before creating a challenge or contacting a provider", async () => {
    mocks.rateUpsert.mockResolvedValue({ count: 2 });

    await expect(requestPassengerChallenge("0712345678")).rejects.toMatchObject({ status: 429, code: "RATE_LIMITED" });
    expect(mocks.challengeCreate).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("rejects the request when Connect delivery fails", async () => {
    mocks.fetch.mockImplementation(async () => ({ ok: false, json: async () => ({}) }));

    await expect(requestPassengerChallenge("0712345678")).rejects.toMatchObject({ status: 503 });
    expect(mocks.challengeCreate).not.toHaveBeenCalled();
  });

  it("accepts a verified Connect phone code and still accepts only valid local email codes", async () => {
    // Remote path: Connect verifies once and returns the canonical phone.
    // Verify is single-use (no idempotent re-presentation): second-step
    // account setup goes through undoVerifyOtp, not a second verify.
    await expect(verifyPassengerChallenge("c".repeat(48), "123456")).resolves.toMatchObject({
      channel: "passenger_sms",
      phone: "+254712345678",
    });
    // Wrong or already-used code: Connect rejects (401 INVALID_CHALLENGE).
    mocks.fetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/v1/otp/verify")) return { ok: false, json: async () => ({ error: "The code is invalid or expired.", code: "INVALID_CHALLENGE" }) };
      return { ok: true, json: async () => ({ messageId: "mail-id" }) };
    });
    await expect(verifyPassengerChallenge("c".repeat(48), "000000")).rejects.toMatchObject({ status: 401, code: "INVALID_CHALLENGE" });

    // Local email path keeps the existing hash/attempt behaviour.
    const id = "a".repeat(48);
    mocks.fetch.mockImplementation(async () => ({ ok: false, json: async () => ({}) }));
    mocks.challengeFindUnique.mockResolvedValue({
      id,
      channel: "passenger_email",
      phone: null,
      email: "passenger@example.com",
      codeHash: hash(id, "123456"),
      expiresAt: new Date(Date.now() + 60000),
      consumedAt: null,
      attempts: 0,
    });

    await expect(verifyPassengerChallenge(id, "123456")).resolves.toMatchObject({
      id,
      channel: "passenger_email",
      email: "passenger@example.com",
    });
    expect(mocks.challengeUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ channel: "passenger_email", attempts: { lt: 5 } }),
      data: { attempts: { increment: 1 } },
    }));

    mocks.challengeFindUnique.mockResolvedValueOnce({
      id,
      channel: "sms",
      phone: "+254712345678",
      email: null,
      codeHash: hash(id, "123456"),
      expiresAt: new Date(Date.now() + 60000),
      consumedAt: null,
      attempts: 0,
    });
    await expect(verifyPassengerChallenge(id, "123456")).rejects.toMatchObject({ status: 401, code: "INVALID_CHALLENGE" });
  });

  it("fails closed when Connect cannot consume a verified phone challenge", async () => {
    // No local row: this is a remote Connect challenge. A failed consume must
    // throw (503), never pass silently, so the account transaction can roll back
    // and no session can be issued against a still-replayable code.
    mocks.fetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/v1/otp/consume")) {
        return { ok: false, json: async () => ({ error: "Connect unavailable", code: "INTERNAL" }) };
      }
      return { ok: true, json: async () => ({}) };
    });
    const tx = { driverAuthChallenge: { findUnique: async () => null } };

    await expect(
      consumePassengerChallenge(tx as never, {
        id: "c".repeat(48),
        channel: "passenger_sms",
        phone: "+254712345678",
        email: null,
      }),
    ).rejects.toMatchObject({ status: 503, code: "SMS_UNAVAILABLE" });
  });

  it("does not accept a code after the challenge expires or its attempt budget is spent", async () => {
    const id = "b".repeat(48);
    mocks.challengeFindUnique.mockResolvedValue({
      id,
      channel: "passenger_email",
      phone: null,
      email: "passenger@example.com",
      codeHash: hash(id, "123456"),
      expiresAt: new Date(0),
      consumedAt: null,
      attempts: 0,
    });
    await expect(verifyPassengerChallenge(id, "123456")).rejects.toMatchObject({ status: 401 });

    mocks.challengeFindUnique.mockResolvedValueOnce({
      id,
      channel: "passenger_email",
      phone: null,
      email: "passenger@example.com",
      codeHash: hash(id, "123456"),
      expiresAt: new Date(Date.now() + 60000),
      consumedAt: null,
      attempts: 5,
    });
    await expect(verifyPassengerChallenge(id, "123456")).rejects.toMatchObject({ status: 401 });
  });
});
