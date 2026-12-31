/**
 * SIMULATION TEST — in-memory City Ride driver completion flow.
 * No database or real provider is touched; completion posts the real ledger
 * function into a fake transaction so the expected journal can be inspected.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CityRideSimulation } from "./helpers/city-ride-simulation-db";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  eligible: vi.fn(() => true),
  sim: null as unknown as CityRideSimulation,
}));

vi.mock("@/lib/db", async () => {
  const helper = await import("./helpers/city-ride-simulation-db");
  mocks.sim = helper.createCityRideSimulationDb();
  return { db: mocks.sim.db };
});
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/driver/eligibility", () => ({
  evaluateDriverApplication: () => ({
    eligible: mocks.eligible(),
    verified: mocks.eligible(),
    reasons: [],
    expiringDocuments: [],
    verifiedDocuments: 0,
    requiredDocuments: 0,
    graceUntil: null,
  }),
}));

import { driverCityRideBookings, driverCityRideCommand } from "@/lib/city-rides/driver";

const sim = () => mocks.sim;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.eligible.mockReturnValue(true);
  mocks.audit.mockResolvedValue(undefined);
  sim().reset({
    booking: { status: "confirmed", paymentStatus: "paid", paymentReference: "SIMPAID001", paidAt: new Date("2026-12-29T10:00:00+03:00") },
  });
});

describe("City Ride driver completion — SIMULATION (in-memory transaction)", () => {
  it("accepts a paid ride, starts it and completes it with the earnings ledger journal", async () => {
    const accepted = await driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" });
    expect(accepted).toEqual({ ok: true, bookingId: "crb-sim", action: "accept", status: "driver_assigned" });
    expect(sim().state.booking).toMatchObject({ driverId: "driver-sim", status: "driver_assigned" });

    const started = await driverCityRideCommand("driver-sim", "crb-sim", { action: "start" });
    expect(started.status).toBe("in_progress");
    expect(sim().state.booking.status).toBe("in_progress");

    const completed = await driverCityRideCommand("driver-sim", "crb-sim", { action: "complete" });
    expect(completed).toEqual({ ok: true, bookingId: "crb-sim", action: "complete", status: "completed" });
    expect(sim().state.booking).toMatchObject({
      status: "completed",
      driverId: "driver-sim",
      paymentStatus: "paid",
    });
    expect(sim().state.booking.completedAt).toBeInstanceOf(Date);

    // postCityRideCompletion actually ran inside the completion transaction.
    expect(sim().state.journals).toHaveLength(1);
    const journal = sim().state.journals[0];
    expect(journal).toMatchObject({
      sourceKey: "city_ride:earnings:crb-sim",
      kind: "earnings",
      cityRideBookingId: "crb-sim",
    });
    expect(journal.postings).toEqual([
      { accountId: "unsettled_fare_liability", direction: "debit", amountMinor: 76_000, driverId: null },
      { accountId: "driver_available", direction: "credit", amountMinor: 70_000, driverId: "driver-sim" },
      { accountId: "mireli_platform_fees_revenue", direction: "credit", amountMinor: 6_000, driverId: null },
    ]);
    const debits = journal.postings.filter((row) => row.direction === "debit").reduce((sum, row) => sum + row.amountMinor, 0);
    const credits = journal.postings.filter((row) => row.direction === "credit").reduce((sum, row) => sum + row.amountMinor, 0);
    expect(debits).toBe(credits);
    // The materialized driver wallet is credited the exact driver fare (KSh 700),
    // and the access fee (KSh 60) is never taken from the driver.
    expect(sim().state.wallet).toMatchObject({
      driverId: "driver-sim",
      availableMinor: 70_000,
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "city_ride.driver_complete",
      entityId: "crb-sim",
    }));
  });

  it("does not post a second earning when completion is repeated", async () => {
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" });
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "start" });
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "complete" });
    await expect(driverCityRideCommand("driver-sim", "crb-sim", { action: "complete" }))
      .rejects.toMatchObject({ code: "BOOKING_NOT_COMPLETABLE" });
    expect(sim().state.journals).toHaveLength(1);
    expect(sim().state.wallet?.availableMinor).toBe(70_000);
  });

  it("refuses completion by, or for, an unpaid booking or another driver", async () => {
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" });
    await expect(driverCityRideCommand("driver-other", "crb-sim", { action: "complete" }))
      .rejects.toMatchObject({ code: "CITY_RIDE_CHANGED" });
    expect(sim().state.journals).toHaveLength(0);

    sim().reset({ booking: { driverId: "driver-sim", status: "driver_assigned", paymentStatus: "unpaid" } });
    await expect(driverCityRideCommand("driver-sim", "crb-sim", { action: "complete" }))
      .rejects.toMatchObject({ code: "BOOKING_NOT_PAID" });
    expect(sim().state.journals).toHaveLength(0);
  });

  it("lists open paid requests without contact details and assigned rides with contact details", async () => {
    const open = await driverCityRideBookings("driver-sim");
    expect(open.eligible).toBe(true);
    expect(open.assigned).toHaveLength(0);
    expect(open.requests).toHaveLength(1);
    expect(open.requests[0].passengerPhone).toBeNull();

    sim().reset({
      booking: { driverId: "driver-sim", status: "driver_assigned", paymentStatus: "paid", paymentReference: "SIMPAID001" },
    });
    const assigned = await driverCityRideBookings("driver-sim");
    expect(assigned.assigned).toHaveLength(1);
    expect(assigned.assigned[0].passengerPhone).toBe("254712345678");
    expect(assigned.requests).toHaveLength(0);
  });

  it("refuses a driver who is not compliance-eligible from accepting a ride", async () => {
    mocks.eligible.mockReturnValue(false);
    await expect(driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" }))
      .rejects.toMatchObject({ code: "DRIVER_INELIGIBLE" });
    expect(sim().state.booking.driverId).toBeNull();
  });

  it.each(["sgr", "airport", "both", "invalid"])("hides City Ride and blocks direct acceptance for %s", async (rideService) => {
    sim().state.driver.rideService = rideService;
    expect(await driverCityRideBookings("driver-sim")).toMatchObject({ cityEnabled: false, requests: [] });
    await expect(driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" })).rejects.toMatchObject({ code: "CITY_RIDE_DISABLED" });
    expect(sim().state.booking.driverId).toBeNull();
  });

  it("keeps an already-assigned ride visible and completable after opting out", async () => {
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "accept" });
    sim().state.driver.rideService = "sgr";
    expect((await driverCityRideBookings("driver-sim")).assigned).toHaveLength(1);
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "start" });
    await driverCityRideCommand("driver-sim", "crb-sim", { action: "complete" });
    expect(sim().state.wallet?.availableMinor).toBe(70_000);
  });
});
