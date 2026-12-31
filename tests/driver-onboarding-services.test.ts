import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, tx, state } = vi.hoisted(() => {
  const state = { rideService: "both" };
  const tx = {
    driver: {
      findUniqueOrThrow: vi.fn(async () => ({ phone: "+254712345678", rideService: state.rideService })),
      update: vi.fn(async (args: { data: { rideService?: string } }) => {
        if (args.data.rideService !== undefined) state.rideService = args.data.rideService;
      }),
    },
    driverApplication: { updateMany: vi.fn(async () => ({ count: 1 })) },
  };
  return { state, tx, db: {
    $transaction: vi.fn(async (work: (client: typeof tx) => unknown) => work(tx)),
    driverApplication: { findUnique: vi.fn(async () => ({
      id: "application", version: 2, status: "draft", ownsVehicle: true,
      documents: [], driver: { rideService: state.rideService },
    })) },
  }};
});
vi.mock("@/lib/db", () => ({ db }));
import { saveProfile } from "@/lib/driver/onboarding";

const profile = {
  expectedVersion: 1, fullName: "Example Driver", phone: "0712345678",
  plate: "KDA123X", capacity: 4, licenceClass: "B", cabType: "Sedan", ownsVehicle: true,
};
beforeEach(() => { vi.clearAllMocks(); state.rideService = "both"; });

describe("driver onboarding ride services", () => {
  it("saves and echoes the selected combination through the profile contract", async () => {
    const saved = await saveProfile("driver-1", { ...profile, rideService: "airport_city" });
    expect(saved.profile.rideService).toBe("airport_city");
    expect(tx.driver.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rideService: "airport_city" }),
    }));
  });
  it("does not replace legacy choices if an older app omits the field", async () => {
    expect((await saveProfile("driver-1", profile)).profile.rideService).toBe("both");
    expect(tx.driver.update.mock.calls[0][0].data).not.toHaveProperty("rideService");
  });
  it("refuses unknown or empty service selections before saving", async () => {
    await expect(saveProfile("driver-1", { ...profile, rideService: "" })).rejects.toMatchObject({ code: "INVALID_SERVICE" });
    await expect(saveProfile("driver-1", { ...profile, rideService: "delivery" })).rejects.toMatchObject({ code: "INVALID_SERVICE" });
    expect(tx.driver.update).not.toHaveBeenCalled();
  });
});
