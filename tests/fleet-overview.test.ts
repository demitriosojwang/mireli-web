import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  driverFindMany: vi.fn(),
  walletFindMany: vi.fn(),
  tripFindMany: vi.fn(),
  allocationFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    driver: { findMany: mocks.driverFindMany },
    driverWallet: { findMany: mocks.walletFindMany },
    trip: { findMany: mocks.tripFindMany },
    earningsAllocation: { findMany: mocks.allocationFindMany },
  },
}));

import { fleetOverview } from "@/lib/fleet/overview";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.driverFindMany.mockResolvedValue([
    { id: "d1", name: "Driver One", plate: "KDW 841T", cabType: "van", capacity: 4, status: "active", rideService: "all" },
    { id: "d2", name: "Driver Two", plate: "KDW 000A", cabType: "car", capacity: 4, status: "suspended", rideService: "sgr" },
  ]);
  mocks.walletFindMany.mockResolvedValue([{ driverId: "d1", availableMinor: 55_000 }]);
  mocks.tripFindMany.mockResolvedValue([
    {
      driverId: "d1", capacity: 4,
      bookings: [{ seats: 2, status: "completed" }, { seats: 1, status: "awaiting_payment" }],
      reservedBookings: [],
    },
  ]);
  mocks.allocationFindMany.mockResolvedValue([
    { driverId: "d1", fareMinor: 100_000, surchargeMinor: 10_000, netMinor: 80_000 },
  ]);
});

describe("Mireli Fleet overview", () => {
  it("aggregates real drivers, trips and earnings without inventing numbers", async () => {
    const overview = await fleetOverview(30);
    expect(overview.totals).toMatchObject({
      drivers: 2,
      active: 1,
      trips: 1,
      grossMinor: 110_000,
      netMinor: 80_000,
      availableMinor: 55_000,
    });
    const one = overview.vehicles.find((v) => v.driverId === "d1");
    expect(one).toMatchObject({
      tripsCompleted: 1,
      occupiedSeats: 2,      // awaiting_payment seats are not counted
      grossMinor: 110_000,
      netMinor: 80_000,
      walletAvailableMinor: 55_000,
      eligible: true,
    });
    const two = overview.vehicles.find((v) => v.driverId === "d2");
    expect(two).toMatchObject({ eligible: false, tripsCompleted: 0, grossMinor: 0, walletAvailableMinor: 0 });
  });

  it("clamps the window so an out-of-range request cannot scan everything", async () => {
    await fleetOverview(100_000);
    const call = mocks.tripFindMany.mock.calls[0][0] as { where: { completedAt: { gte: Date } } };
    const days = (Date.now() - call.where.completedAt.gte.getTime()) / (24 * 60 * 60_000);
    expect(days).toBeGreaterThan(360);
    expect(days).toBeLessThanOrEqual(366);
  });
});
