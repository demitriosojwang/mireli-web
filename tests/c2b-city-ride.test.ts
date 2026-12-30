/**
 * City Ride Paybill (C2B) confirmation matching — SIMULATION with mocked DB.
 * No Daraja endpoint is called and no real money moves.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  confirmCityRidePayment: vi.fn(),
  confirmBookingPayment: vi.fn(),
  verifyCallbackToken: vi.fn(),
  resolveDaraja: vi.fn(),
  state: {
    ride: null as null | {
      id: string; code: string; totalMinor: number; status: string; paymentStatus: string;
    },
    mpesa: [] as Record<string, unknown>[],
  },
  txCreate: vi.fn(),
  txFindUnique: vi.fn(),
  txQueryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    booking: { findUnique: vi.fn(async () => null) },
    cityRideBooking: {
      findUnique: vi.fn(async ({ where }: { where: { code: string } }) =>
        mocks.state.ride && mocks.state.ride.code === where.code ? { id: mocks.state.ride.id } : null),
    },
    mpesaTransaction: {
      findUnique: vi.fn(async ({ where }: { where: { checkoutRequestId: string } }) =>
        mocks.state.mpesa.find((row) => row.checkoutRequestId === where.checkoutRequestId) ?? null),
    },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work({
      $queryRaw: mocks.txQueryRaw,
      cityRideBooking: {
        findUnique: vi.fn(async () => (mocks.state.ride ? { ...mocks.state.ride } : null)),
      },
      mpesaTransaction: {
        findUnique: mocks.txFindUnique,
        create: mocks.txCreate,
      },
    })),
  },
}));
vi.mock("@/lib/money", () => ({ confirmBookingPayment: mocks.confirmBookingPayment }));
vi.mock("@/lib/city-rides/payment", () => ({ confirmCityRidePayment: mocks.confirmCityRidePayment }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/daraja", () => ({
  resolveDaraja: mocks.resolveDaraja,
  verifyCallbackToken: mocks.verifyCallbackToken,
  RESULT_CODES: { SUCCESS: "0" },
  generateMpesaReceipt: vi.fn(() => "SIMRECEIPT"),
}));

import { POST } from "@/app/api/pay/mpesa/c2b/route";

function request(overrides: Record<string, unknown> = {}) {
  return new NextRequest("https://mireli.test/api/pay/mpesa/c2b?mireli_token=good", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      TransID: "TX-CR-1",
      TransTime: "20261230120000",
      TransAmount: "760",
      BusinessShortCode: "7106604",
      BillRefNumber: "CR-ABC12345",
      MSISDN: "254712345678",
      ...overrides,
    }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.ride = {
    id: "crb-1",
    code: "CR-ABC12345",
    totalMinor: 76_000,
    status: "awaiting_payment",
    paymentStatus: "unpaid",
  };
  mocks.state.mpesa = [];
  mocks.txQueryRaw.mockResolvedValue([]);
  mocks.txCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    mocks.state.mpesa.push(data);
    return data;
  });
  mocks.txFindUnique.mockImplementation(async ({ where }: { where: { checkoutRequestId: string } }) =>
    mocks.state.mpesa.find((row) => row.checkoutRequestId === where.checkoutRequestId) ?? null);
  mocks.confirmCityRidePayment.mockResolvedValue(true);
  mocks.audit.mockResolvedValue(undefined);
  mocks.resolveDaraja.mockResolvedValue({ shortcode: "7106604", mode: "live" });
  mocks.verifyCallbackToken.mockImplementation((scope: string, token: string | null) => scope === "c2b" && token === "good");
});

describe("C2B City Ride confirmations", () => {
  it("confirms an exact shilling amount against the minor-unit booking total", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.txCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        cityRideBookingId: "crb-1",
        amount: 76_000,
        status: "confirmed",
        mpesaReceipt: "TX-CR-1",
      }),
    }));
    expect(mocks.confirmCityRidePayment).toHaveBeenCalledWith("crb-1", {
      receipt: "TX-CR-1",
      checkoutRequestId: "TX-CR-1",
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "payment.c2b_confirmed",
      entity: "city_ride_booking",
      entityId: "crb-1",
    }));
    expect(mocks.confirmBookingPayment).not.toHaveBeenCalled();
  });

  it("keeps an underpayment as a finance exception and never confirms the ride", async () => {
    await POST(request({ TransAmount: "700" }));

    expect(mocks.txCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        status: "failed",
        amount: 70_000,
        resultDesc: expect.stringContaining("exactly KSh 760"),
      }),
    }));
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "payment.c2b_mismatch",
      entity: "city_ride_booking",
    }));
  });

  it("keeps an overpayment as a finance exception", async () => {
    await POST(request({ TransAmount: "800" }));
    expect(mocks.txCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed", amount: 80_000 }),
    }));
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
  });

  it("ignores a duplicated TransID without writing or confirming twice", async () => {
    mocks.state.mpesa.push({ checkoutRequestId: "TX-CR-1", status: "confirmed" });
    await POST(request());
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
  });

  it("does not confirm a ride that is already paid or not awaiting payment", async () => {
    mocks.state.ride!.status = "confirmed";
    mocks.state.ride!.paymentStatus = "paid";
    await POST(request());
    expect(mocks.txCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "failed" }),
    }));
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
  });

  it("accepts and audits an unknown CR- account reference", async () => {
    const response = await POST(request({ BillRefNumber: "CR-NOTFOUND" }));
    expect(response.status).toBe(200);
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "payment.c2b_unknown_account" }));
  });

  it("ignores confirmations for a different shortcode before any lookup", async () => {
    await POST(request({ BusinessShortCode: "999999" }));
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "payment.c2b_ignored" }));
  });

  it("rejects unauthenticated callbacks before touching any payment state", async () => {
    const forged = new NextRequest("https://mireli.test/api/pay/mpesa/c2b?mireli_token=bad", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ TransID: "TX-CR-X", BillRefNumber: "CR-ABC12345", TransAmount: "760" }),
    });
    const forgedResponse = await POST(forged);
    expect(forgedResponse.status).toBe(401);
    expect(mocks.txCreate).not.toHaveBeenCalled();
    expect(mocks.confirmCityRidePayment).not.toHaveBeenCalled();
  });
});
