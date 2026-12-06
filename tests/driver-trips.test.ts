import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  applicationFindUnique: vi.fn(),
  tripFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    driverApplication: { findUnique: mocks.applicationFindUnique },
    trip: { findMany: mocks.tripFindMany },
  },
}));
vi.mock("@/lib/driver/eligibility", () => ({
  evaluateDriverApplication: () => ({ eligible: true }),
}));
vi.mock("@/lib/money", () => ({ settleCompletedTrip: vi.fn() }));

import { driverTrips } from "@/lib/driver/trips";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.applicationFindUnique.mockResolvedValue({ driver: { status: "active" }, documents: [] });
  mocks.tripFindMany.mockResolvedValue([{
    id: "trip-1",
    status: "scheduled",
    departureAt: new Date("2026-11-01T08:00:00Z"),
    capacity: 4,
    direction: "TO_TERMINUS",
    route: { name: "North Coast", stages: [] },
    driverProgress: [],
    bookings: [
      {
        id: "unpaid-booking",
        status: "awaiting_payment",
        isCharter: false,
        seats: 1,
        boardedSeats: 0,
        noShowSeats: 0,
        passenger: { name: "Unpaid Passenger" },
      },
      {
        id: "paid-booking",
        status: "confirmed",
        isCharter: false,
        seats: 1,
        boardedSeats: 0,
        noShowSeats: 0,
        passengerName: "Paid Passenger",
        passenger: { name: "Paid Passenger" },
      },
    ],
  }]);
});

afterEach(() => vi.restoreAllMocks());

describe("driver passenger manifest visibility", () => {
  it("shows only payment-confirmed bookings and queries those statuses explicitly", async () => {
    const result = await driverTrips("driver-1");

    expect(mocks.tripFindMany).toHaveBeenCalledWith(expect.objectContaining({
      include: expect.objectContaining({
        bookings: expect.objectContaining({
          where: { status: { in: ["confirmed", "boarded", "completed", "no_show"] } },
        }),
      }),
    }));
    expect(result.trips[0].passengers.map((passenger) => passenger.id)).toEqual(["paid-booking"]);
    expect(result.trips[0].passengers[0].homeLocation).toBeNull();
    expect(JSON.stringify(result.trips)).not.toContain("Unpaid Passenger");
  });

  it("exposes a charter destination pin only after the driver can see passenger contact details", async () => {
    mocks.tripFindMany.mockResolvedValueOnce([{
      id: "trip-1",
      status: "scheduled",
      departureAt: new Date("2026-11-01T08:00:00Z"),
      capacity: 4,
      direction: "FROM_TERMINUS",
      route: { name: "North Coast", stages: [] },
      driverProgress: [{ driverId: "driver-1", phase: "accepted", version: 1 }],
      bookings: [{
        id: "charter-booking",
        status: "confirmed",
        isCharter: true,
        homePickup: true,
        homeAddress: "Pinned destination near Nyali",
        homeLat: -4.02,
        homeLng: 39.71,
        seats: 1,
        boardedSeats: 0,
        noShowSeats: 0,
        passengerName: "Paid Passenger",
        passengerPhone: "+254712345678",
        passenger: { name: "Paid Passenger", phone: "+254712345678" },
      }],
    }]);

    const result = await driverTrips("driver-1");

    expect(result.trips[0].passengers[0]).toMatchObject({
      homePickup: true,
      homeAddress: "Pinned destination near Nyali",
      homeLocation: { lat: -4.02, lng: 39.71 },
    });
  });

  it("shares an approved shared-hail map pin with the assigned driver", async () => {
    mocks.tripFindMany.mockResolvedValueOnce([{
      id: "trip-1",
      status: "scheduled",
      departureAt: new Date("2026-11-01T08:00:00Z"),
      capacity: 4,
      direction: "FROM_TERMINUS",
      route: { name: "North Coast", stages: [] },
      driverProgress: [{ driverId: "driver-1", phase: "accepted", version: 1 }],
      bookings: [{
        id: "hail-booking",
        status: "confirmed",
        isCharter: false,
        homePickup: true,
        homeAddress: "Pinned drop-off on North Coast route",
        homeLat: -4.02,
        homeLng: 39.71,
        seats: 1,
        boardedSeats: 0,
        noShowSeats: 0,
        passengerName: "Paid Passenger",
        passengerPhone: "+254712345678",
        passenger: { name: "Paid Passenger", phone: "+254712345678" },
      }],
    }]);

    const result = await driverTrips("driver-1");

    expect(result.trips[0].passengers[0]).toMatchObject({
      homePickup: true,
      homeAddress: "Pinned drop-off on North Coast route",
      homeLocation: { lat: -4.02, lng: 39.71 },
    });
  });
});
