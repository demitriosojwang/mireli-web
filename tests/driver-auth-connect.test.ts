import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rateUpsert: vi.fn(),
  challengeFindUnique: vi.fn(),
  driverFindUnique: vi.fn(),
  driverCreate: vi.fn(),
  driverUpdate: vi.fn(),
  driverApplicationUpsert: vi.fn(),
  driverSessionRevoke: vi.fn(),
  driverSessionCreate: vi.fn(),
  driverSessionUpdateMany: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/db", () => {
  const db = {
    driverRateLimit: { upsert: mocks.rateUpsert },
    driverAuthChallenge: {
      create: vi.fn(),
      findUnique: mocks.challengeFindUnique,
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    driver: {
      findUnique: mocks.driverFindUnique,
      create: mocks.driverCreate,
      update: mocks.driverUpdate,
    },
    driverApplication: { upsert: mocks.driverApplicationUpsert },
    driverSession: {
      updateMany: mocks.driverSessionUpdateMany,
      create: mocks.driverSessionCreate,
    },
  };
  return { db: { ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) } };
});

import { verifyChallenge } from "@/lib/driver/auth";

const phone = "+254712345678";
const challengeId = "c".repeat(48);
const driver = { id: "driver-1", name: "Existing Driver", phone, email: null };

function setConnectFetch(consumeOk: boolean) {
  mocks.fetch.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/v1/otp/verify")) {
      return {
        ok: true,
        json: async () => ({ ok: true, verified: true, challengeId, phone, purpose: "login" }),
      };
    }
    if (u.endsWith("/v1/otp/consume")) {
      return consumeOk
        ? { ok: true, json: async () => ({ ok: true }) }
        : { ok: false, json: async () => ({ error: "Connect unavailable", code: "INTERNAL" }) };
    }
    return { ok: false, json: async () => ({}) };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("MIRELI_DEMO_MODE", "false");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("DRIVER_AUTH_SECRET", "a".repeat(48));
  vi.stubEnv("E302_CONNECT_BASE_URL", "https://connect.example.test");
  vi.stubEnv("E302_API_KEY", "e302_live_test");
  mocks.rateUpsert.mockResolvedValue({ count: 1 });
  mocks.challengeFindUnique.mockResolvedValue(null);
  mocks.driverFindUnique.mockResolvedValue(driver);
  mocks.driverUpdate.mockResolvedValue(driver);
  mocks.driverCreate.mockResolvedValue(driver);
  mocks.driverApplicationUpsert.mockResolvedValue({ driverId: driver.id });
  mocks.driverSessionRevoke.mockResolvedValue({ count: 0 });
  mocks.driverSessionCreate.mockResolvedValue({ id: "session-1" });
  mocks.driverSessionUpdateMany.mockResolvedValue({ count: 1 });
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("driver Connect sign-in consume", () => {
  it("revokes the session it just created when Connect consume fails", async () => {
    setConnectFetch(false);

    await expect(
      verifyChallenge({ challengeId, code: "123456", deviceId: "device-12345" }),
    ).rejects.toMatchObject({ status: 503, code: "SMS_UNAVAILABLE" });

    // A session row was created inside the transaction against the live token.
    expect(mocks.driverSessionCreate).toHaveBeenCalledTimes(1);
    const createdHash = mocks.driverSessionCreate.mock.calls[0][0].data.tokenHash as string;
    expect(createdHash).toMatch(/^[a-f0-9]{64}$/);

    // The same token hash must then be revoked so no usable token leaks.
    expect(mocks.driverSessionUpdateMany).toHaveBeenCalledWith({
      where: { tokenHash: createdHash, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("returns a usable token when Connect consume succeeds", async () => {
    setConnectFetch(true);

    const result = await verifyChallenge({ challengeId, code: "123456", deviceId: "device-12345" });

    expect(result.token).toHaveLength(43);
    const createdHash = mocks.driverSessionCreate.mock.calls[0][0].data.tokenHash as string;
    const revokeByHash = mocks.driverSessionUpdateMany.mock.calls.filter(
      (call: unknown[]) => (call[0] as { where?: { tokenHash?: string } }).where?.tokenHash === createdHash,
    );
    expect(revokeByHash).toHaveLength(0);
  });
});
