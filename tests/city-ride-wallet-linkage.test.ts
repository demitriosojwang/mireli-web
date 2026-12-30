/**
 * City Ride → driver wallet linkage.
 *
 * These are in-memory unit tests with a mocked Prisma client. No database,
 * provider or real money is touched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cityRideFindMany: vi.fn(),
  ledgerEntryFindMany: vi.fn(),
  ledgerPostingFindFirst: vi.fn(),
  ledgerPostingFindMany: vi.fn(),
  earningsAllocationFindMany: vi.fn(),
  withdrawalFindMany: vi.fn(),
  withdrawalAttemptFindMany: vi.fn(),
  bookingFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    cityRideBooking: { findMany: mocks.cityRideFindMany },
    ledgerEntry: { findMany: mocks.ledgerEntryFindMany },
    ledgerPosting: { findFirst: mocks.ledgerPostingFindFirst, findMany: mocks.ledgerPostingFindMany },
    earningsAllocation: { findMany: mocks.earningsAllocationFindMany },
    withdrawal: { findMany: mocks.withdrawalFindMany },
    withdrawalAttempt: { findMany: mocks.withdrawalAttemptFindMany },
    booking: { findMany: mocks.bookingFindMany },
  },
}));

import { pendingEarnings, walletTransactions } from "@/lib/finance/wallet";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ledgerEntryFindMany.mockResolvedValue([]);
  mocks.ledgerPostingFindMany.mockResolvedValue([]);
  mocks.earningsAllocationFindMany.mockResolvedValue([]);
  mocks.withdrawalFindMany.mockResolvedValue([]);
  mocks.withdrawalAttemptFindMany.mockResolvedValue([]);
  mocks.bookingFindMany.mockResolvedValue([]);
  mocks.cityRideFindMany.mockResolvedValue([]);
});

describe("City Ride pending earnings", () => {
  it("counts paid, assigned and unfinished City Rides at the posted driver fare", async () => {
    mocks.cityRideFindMany.mockResolvedValue([
      { id: "crb-1", driverFareMinor: 70_000 },
      { id: "crb-2", driverFareMinor: 25_000 },
    ]);

    const pending = await pendingEarnings("driver-1");

    expect(pending).toEqual({ pendingMinor: 95_000, trips: 2 });
    expect(mocks.cityRideFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        driverId: "driver-1",
        paymentStatus: "paid",
        status: { in: ["confirmed", "driver_assigned", "in_progress"] },
      },
    }));
  });

  it("returns zero when there are no held bookings or City Rides", async () => {
    const pending = await pendingEarnings("driver-1");
    expect(pending).toEqual({ pendingMinor: 0, trips: 0 });
    expect(mocks.ledgerEntryFindMany).toHaveBeenCalledTimes(1);
  });

  it("does not include another driver's or an unpaid City Ride in the query", async () => {
    await pendingEarnings("driver-1");
    const where = mocks.cityRideFindMany.mock.calls[0][0].where;
    expect(where.driverId).toBe("driver-1");
    expect(where.paymentStatus).toBe("paid");
    expect(where.status.in).not.toContain("awaiting_payment");
    expect(where.status.in).not.toContain("completed");
  });
});

describe("City Ride wallet history lines", () => {
  it("shows a completed City Ride as a trip earning with gross fare and access fee", async () => {
    mocks.ledgerPostingFindMany.mockResolvedValue([
      {
        id: "posting-1",
        direction: "credit",
        amountMinor: 70_000,
        journal: {
          id: "journal-1",
          reference: "JRN-SIM-1",
          kind: "earnings",
          description: "City Ride crb-1 completion: driver fare and access fee",
          occurredAt: new Date("2026-12-29T11:00:00+03:00"),
          bookingId: null,
          cityRideBookingId: "crb-1",
          tripId: null,
          withdrawalId: null,
        },
      },
    ]);
    mocks.cityRideFindMany.mockResolvedValue([
      { id: "crb-1", driverFareMinor: 70_000, accessFeeMinor: 6_000, totalMinor: 76_000 },
    ]);

    const page = await walletTransactions("driver-1", new URL("https://mireli.test/api/v1/driver/wallet/transactions?limit=20"));

    expect(page.lines).toHaveLength(1);
    expect(page.lines[0]).toMatchObject({
      type: "trip_earning",
      direction: "credit",
      amountMinor: 70_000,
      status: "available",
      tripId: null,
      bookingId: null,
      cityRideBookingId: "crb-1",
      grossMinor: 76_000,
      commissionMinor: 0,
      platformFeeMinor: 6_000,
      netMinor: 70_000,
      reference: "JRN-SIM-1",
    });
  });
});
