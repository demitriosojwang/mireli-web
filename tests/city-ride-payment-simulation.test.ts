/**
 * SIMULATION TESTS — CITY RIDE M-PESA PAYMENT.
 *
 * Every test in this file is a simulation. It uses a fake in-memory Prisma
 * stand-in and the Daraja mock responses below. No real STK prompt is sent,
 * no Safaricom endpoint is called, and no real money moves. Receipts use
 * "SIM..." prefixes so simulated payments are never mistaken for real ones.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { CityRideSimulation } from "./helpers/city-ride-simulation-db";

const mocks = vi.hoisted(() => ({
  stkPush: vi.fn(),
  queryStkResult: vi.fn(),
  audit: vi.fn(),
  confirmBookingPayment: vi.fn(),
  confirmAirportTransferPayment: vi.fn(),
  sim: null as unknown as CityRideSimulation,
}));

vi.mock("@/lib/db", async () => {
  const helper = await import("./helpers/city-ride-simulation-db");
  mocks.sim = helper.createCityRideSimulationDb();
  return { db: mocks.sim.db };
});
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/money", () => ({
  confirmBookingPayment: mocks.confirmBookingPayment,
  confirmAirportTransferPayment: mocks.confirmAirportTransferPayment,
}));
vi.mock("@/lib/daraja", () => ({
  PAYMENT_INTENT_PREFIX: "mireli-intent:",
  isPaymentIntentId: (value: string) => value.startsWith("mireli-intent:"),
  RESULT_CODES: { SUCCESS: "0", CANCELLED: "1032", TIMEOUT: "1007" },
  stkPush: mocks.stkPush,
  queryStkResult: mocks.queryStkResult,
  verifyCallbackToken: () => true,
}));
vi.mock("@/lib/session", () => ({
  getPassengerSession: async () => ({ id: "passenger-sim", name: "Simulated Passenger" }),
  normalizePhone: (value: string) => {
    const digits = value.replace(/\D/g, "");
    if (/^254(7|1)\d{8}$/.test(digits)) return digits;
    if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
    if (/^(7|1)\d{8}$/.test(digits)) return `254${digits}`;
    return null;
  },
}));
vi.mock("@/lib/city-rides/rate-limit", () => ({ enforceCityRideRateLimit: async () => true }));

import { startCityRidePayment, verifyCityRidePayment, confirmCityRidePayment } from "@/lib/city-rides/payment";
import { POST as stkCallback } from "@/app/api/pay/mpesa/callback/route";
import { POST as cityRideBookingAction } from "@/app/api/city-rides/bookings/[id]/route";

const sim = () => mocks.sim;

beforeEach(() => {
  vi.clearAllMocks();
  sim().reset();
  mocks.audit.mockResolvedValue(undefined);
  mocks.stkPush.mockResolvedValue({
    ok: true,
    checkoutRequestId: "ws_CO_SIM_OK",
    merchantRequestId: "merchant-sim-ok",
    responseCode: "0",
    responseDescription: "Simulated STK accepted — no real prompt sent",
  });
  mocks.queryStkResult.mockResolvedValue({
    resultCode: "0",
    resultDesc: "Simulated payment success — no real money moved",
    mpesaReceipt: "SIMREC0001",
  });
  mocks.confirmBookingPayment.mockResolvedValue(true);
  mocks.confirmAirportTransferPayment.mockResolvedValue(true);
});

describe("City Ride M-Pesa payment — SIMULATION (mock Daraja, no real money)", () => {
  it("SIMULATION: starts a mock STK push, verifies the mock receipt and posts the real collection journal", async () => {
    const started = await startCityRidePayment({
      bookingId: "crb-sim",
      passengerId: "passenger-sim",
      phone: "0712345678",
    });
    expect(started).toMatchObject({ ok: true, amount: 76_000, phone: "254712345678" });
    expect(mocks.stkPush).toHaveBeenCalledWith(
      "254712345678",
      76_000,
      "CR-SIM001",
      expect.any(String),
    );
    const tx = sim().state.transactions[0];
    expect(tx).toMatchObject({
      cityRideBookingId: "crb-sim",
      status: "stk_push_sent",
      checkoutRequestId: "ws_CO_SIM_OK",
      amount: 76_000,
    });

    // The mock verify step stands in for the passenger entering their PIN.
    const verified = await verifyCityRidePayment({ bookingId: "crb-sim", passengerId: "passenger-sim" });
    expect(verified).toMatchObject({ ok: true, receipt: "SIMREC0001", amountMinor: 76_000, status: "confirmed" });
    expect(sim().state.booking).toMatchObject({
      status: "confirmed",
      paymentStatus: "paid",
      paymentReference: "SIMREC0001",
    });
    expect(tx.status).toBe("confirmed");

    // postCityRideCollection actually ran and wrote the balanced collection journal.
    expect(sim().state.journals).toHaveLength(1);
    const journal = sim().state.journals[0];
    expect(journal).toMatchObject({
      sourceKey: "city_ride:collection:crb-sim",
      kind: "collection",
      cityRideBookingId: "crb-sim",
    });
    expect(journal.postings).toEqual([
      { accountId: "passenger_collections", direction: "debit", amountMinor: 76_000, driverId: null },
      { accountId: "unsettled_fare_liability", direction: "credit", amountMinor: 76_000, driverId: null },
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "city_ride.payment_confirmed",
      entityId: "crb-sim",
      metadata: expect.objectContaining({ receipt: "SIMREC0001" }),
    }));
  });

  it("SIMULATION: the passenger pay/verify route runs the mock STK flow and posts the collection journal", async () => {
    const request = (body: Record<string, unknown>) => new Request("https://mireli.test/api/city-rides/bookings/crb-sim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const paid = await cityRideBookingAction(request({ action: "pay", phone: "0712345678" }), {
      params: Promise.resolve({ id: "crb-sim" }),
    });
    expect(paid.status).toBe(200);
    expect(await paid.json()).toMatchObject({ ok: true, amount: 76_000, phone: "254712345678" });
  
    const verified = await cityRideBookingAction(request({ action: "verify" }), {
      params: Promise.resolve({ id: "crb-sim" }),
    });
    expect(verified.status).toBe(200);
    expect(await verified.json()).toMatchObject({ ok: true, receipt: "SIMREC0001", status: "confirmed" });
    expect(sim().state.journals).toHaveLength(1);
    expect(sim().state.journals[0].sourceKey).toBe("city_ride:collection:crb-sim");
  });

  it("SIMULATION: a signed mock STK callback confirms the City Ride and posts only one collection journal", async () => {
    sim().addTransaction({
      checkoutRequestId: "ws_CO_SIM_CALLBACK",
      status: "stk_push_sent",
    });
    const callback = () => new NextRequest(
      "https://mireli.test/api/pay/mpesa/callback?mireli_token=simulated-token",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          Body: {
            stkCallback: {
              MerchantRequestID: "merchant-sim",
              CheckoutRequestID: "ws_CO_SIM_CALLBACK",
              ResultCode: 0,
              ResultDesc: "Simulated callback success — no real money moved",
              CallbackMetadata: {
                Item: [{ Name: "MpesaReceiptNumber", Value: "SIMCB00001" }],
              },
            },
          },
        }),
      },
    );

    const first = await stkCallback(callback());
    expect(first.status).toBe(200);
    expect(sim().state.transactions[0]).toMatchObject({
      status: "confirmed",
      mpesaReceipt: "SIMCB00001",
    });
    expect(sim().state.booking).toMatchObject({
      status: "confirmed",
      paymentStatus: "paid",
      paymentReference: "SIMCB00001",
    });
    expect(sim().state.journals).toHaveLength(1);
    expect(sim().state.journals[0].sourceKey).toBe("city_ride:collection:crb-sim");
    expect(mocks.confirmBookingPayment).not.toHaveBeenCalled();
    expect(mocks.confirmAirportTransferPayment).not.toHaveBeenCalled();

    // A duplicate simulated callback is accepted but posts nothing new.
    const second = await stkCallback(callback());
    expect(second.status).toBe(200);
    expect(sim().state.journals).toHaveLength(1);
    expect(sim().state.transactions).toHaveLength(1);
  });

  it("SIMULATION: rejects a mock confirmed transaction with the wrong amount and posts no journal", async () => {
    sim().addTransaction({
      checkoutRequestId: "ws_CO_SIM_WRONG",
      status: "confirmed",
      amount: 75_000,
      mpesaReceipt: "SIMWRONG01",
    });
    await expect(confirmCityRidePayment("crb-sim", {
      receipt: "SIMWRONG01",
      checkoutRequestId: "ws_CO_SIM_WRONG",
    })).rejects.toMatchObject({ code: "CITY_RIDE_PAYMENT_MISMATCH" });
    expect(sim().state.journals).toHaveLength(0);
    expect(sim().state.booking).toMatchObject({ status: "awaiting_payment", paymentStatus: "unpaid" });
  });

  it("SIMULATION: verify repairs the collection journal when a mock callback wins the confirmation race", async () => {
    sim().addTransaction({ checkoutRequestId: "ws_CO_SIM_RACE", status: "stk_push_sent" });
    // While verify is waiting on the provider query, the callback confirms the
    // same transaction first. Verify loses the CAS and must still post the journal.
    mocks.queryStkResult.mockImplementation(async () => {
      const row = sim().state.transactions[0];
      row.status = "confirmed";
      row.mpesaReceipt = "SIMRACE001";
      return { resultCode: "0", resultDesc: "Simulated race success", mpesaReceipt: "SIMRACE001" };
    });
    const verified = await verifyCityRidePayment({ bookingId: "crb-sim", passengerId: "passenger-sim" });
    expect(verified).toMatchObject({ ok: true, receipt: "SIMRACE001", status: "confirmed" });
    expect(sim().state.booking).toMatchObject({ status: "confirmed", paymentStatus: "paid", paymentReference: "SIMRACE001" });
    expect(sim().state.journals).toHaveLength(1);
    expect(sim().state.journals[0].sourceKey).toBe("city_ride:collection:crb-sim");
  });

  it("SIMULATION: a failed mock STK prompt marks the transaction failed and posts no journal", async () => {
    sim().addTransaction({ checkoutRequestId: "ws_CO_SIM_FAIL", status: "stk_push_sent" });
    mocks.queryStkResult.mockResolvedValue({
      resultCode: "1032",
      resultDesc: "Simulated user cancelled the STK prompt",
    });
    await expect(verifyCityRidePayment({ bookingId: "crb-sim", passengerId: "passenger-sim" }))
      .rejects.toMatchObject({ code: "PAYMENT_FAILED", status: 402 });
    expect(sim().state.transactions[0].status).toBe("failed");
    expect(sim().state.booking).toMatchObject({ status: "awaiting_payment", paymentStatus: "unpaid" });
    expect(sim().state.journals).toHaveLength(0);
  });
});
