import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bookingFindMany: vi.fn(),
  driverFindMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    cityRideBooking: { findMany: mocks.bookingFindMany },
    driver: { findMany: mocks.driverFindMany },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { listPassengerCityRideBookings } from "@/lib/city-rides/service";

const baseBooking = {
  id: "crb-1",
  code: "CR-ABC123",
  quoteId: "quote-1",
  passengerId: "passenger-1",
  passengerName: "Test Passenger",
  passengerPhone: "254712345678",
  pickupLabel: "Mombasa CBD",
  pickupLat: -4.0547,
  pickupLng: 39.6636,
  dropoffLabel: "Nyali Centre",
  dropoffLat: -4.0333,
  dropoffLng: 39.7051,
  distanceMeters: 7_000,
  ruleId: "rule-1",
  ruleVersion: 1,
  driverFareMinor: 70_000,
  accessFeeMinor: 6_000,
  totalMinor: 76_000,
  currency: "KES",
  status: "driver_assigned",
  paymentStatus: "paid",
  driverId: null as string | null,
  paymentReference: "MOCK123",
  paidAt: new Date("2026-12-30T09:00:00Z"),
  completedAt: null,
  cancelledAt: null,
  createdAt: new Date("2026-12-30T08:55:00Z"),
};

beforeEach(() => {
  mocks.bookingFindMany.mockReset();
  mocks.driverFindMany.mockReset();
});

describe("listPassengerCityRideBookings driver details", () => {
  it("attaches the assigned driver's public details without contact information", async () => {
    mocks.bookingFindMany.mockResolvedValue([{ ...baseBooking, driverId: "drv-1" }]);
    mocks.driverFindMany.mockResolvedValue([
      { id: "drv-1", name: "Amina Juma", cabType: "Toyota Sienta", capacity: 4, plate: "KDA 123X", rating: 4.9 },
    ]);

    const [ride] = await listPassengerCityRideBookings("passenger-1");

    expect(ride.driver).toEqual({
      name: "Amina Juma",
      vehicle: "Toyota Sienta",
      capacity: 4,
      plate: "KDA 123X",
      rating: 4.9,
    });
    expect(JSON.stringify(ride.driver)).not.toMatch(/phone|email|mpesa/i);
    expect(mocks.driverFindMany).toHaveBeenCalledWith({
      where: { id: { in: ["drv-1"] } },
      select: { id: true, name: true, cabType: true, capacity: true, plate: true, rating: true },
    });
  });

  it("reports no driver while the ride is still finding one", async () => {
    mocks.bookingFindMany.mockResolvedValue([{ ...baseBooking, status: "confirmed", driverId: null }]);

    const [ride] = await listPassengerCityRideBookings("passenger-1");

    expect(ride.driver).toBeNull();
    expect(mocks.driverFindMany).not.toHaveBeenCalled();
  });
});
