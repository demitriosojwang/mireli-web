import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  driver: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  payoutRecord: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
  platformConfig: { findUnique: vi.fn() },
  driverPayoutDestination: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
  withdrawal: { count: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db }));
vi.mock("@/lib/daraja", () => ({ driverPayoutProviderReady: () => false, resolveDaraja: vi.fn() }));
vi.mock("@/lib/payout-settlement", () => ({ sendPayout: vi.fn() }));
import { driverEarnings } from "@/lib/driver/earnings";
import { requestPayoutDestination } from "@/lib/driver/beneficiary";

const driver = { phone: "+254712345678", mpesaNumber: "", payoutDestination: null };
const request = { accountName: "Example Driver", phoneNumber: "0712345678", expectedVersion: 0, acknowledged: true };

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (fn) => fn(db));
  db.driver.findUnique.mockResolvedValue(driver);
  db.driver.findUniqueOrThrow.mockResolvedValue(driver);
  db.payoutRecord.findMany.mockResolvedValue([]);
  db.payoutRecord.groupBy.mockResolvedValue([]);
  db.payoutRecord.count.mockResolvedValue(0);
  db.withdrawal.count.mockResolvedValue(0);
  db.platformConfig.findUnique.mockResolvedValue({ payoutMode: "driver_self_service" });
  db.driverPayoutDestination.findUnique.mockResolvedValue(null);
});

describe("Android payout beneficiary contract", () => {
  it("exposes the editor for a driver with a valid profile phone even while payouts are off", async () => {
    const result = await driverEarnings("driver-1", new URL("https://mireli.example/api/v1/driver/earnings"));
    expect(result).toMatchObject({ payoutDestinationPhoneEditable: true, destinationMasked: null, destination: { status: "not_configured", version: 0 } });
  });
  it("does not expose the editor before the profile number is valid", async () => {
    db.driver.findUnique.mockResolvedValue({ ...driver, phone: "" });
    expect(await driverEarnings("driver-1", new URL("https://mireli.example/api/v1/driver/earnings"))).toMatchObject({ payoutDestinationPhoneEditable: false });
  });
  it("accepts a matching normalized number exclusively for pending review", async () => {
    await expect(requestPayoutDestination("driver-1", request)).resolves.toEqual({ ok: true });
    expect(db.driverPayoutDestination.create).toHaveBeenCalledWith({ data: expect.objectContaining({ driverId: "driver-1", phone: driver.phone }) });
  });
  it("refuses a different phone instead of silently substituting it", async () => {
    await expect(requestPayoutDestination("driver-1", { ...request, phoneNumber: "0722222222" })).rejects.toMatchObject({ code: "PAYOUT_PHONE_MISMATCH" });
    expect(db.driverPayoutDestination.create).not.toHaveBeenCalled();
  });
  it("blocks a beneficiary change while a wallet withdrawal is unresolved", async () => {
    db.withdrawal.count.mockResolvedValue(1);
    await expect(requestPayoutDestination("driver-1", request)).rejects.toMatchObject({ code: "TRANSFER_UNRESOLVED" });
    expect(db.driverPayoutDestination.create).not.toHaveBeenCalled();
  });
});
