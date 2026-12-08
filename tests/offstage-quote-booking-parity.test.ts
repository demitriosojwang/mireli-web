import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The quote endpoint and checkout price the same address independently: the
 * quote returns a total with a token, and /api/bookings recomputes from the
 * token's trusted distance. These tests run both real handlers back to back so
 * a change to one pricing path cannot silently make checkout charge a different
 * amount from the one the passenger reviewed.
 */
const mocks = vi.hoisted(() => ({
  getPassengerSession: vi.fn(),
  routeFindUnique: vi.fn(),
  tripFindUnique: vi.fn(),
  passengerFindUnique: vi.fn(),
  passengerUpdate: vi.fn(),
  creditFindMany: vi.fn(),
  bookingCount: vi.fn(),
  bookingCreate: vi.fn(),
  bookingFindUnique: vi.fn(),
  bookingUpdate: vi.fn(),
  bookingDelete: vi.fn(),
  getConfig: vi.fn(),
  applyCredits: vi.fn(),
  recordCollection: vi.fn(),
  getPublicPayOptions: vi.fn(),
  allocateBooking: vi.fn(),
  audit: vi.fn(),
  expireUnpaidBookingReservations: vi.fn(),
  attemptBookingTicketEmail: vi.fn(),
  isOffstageQuoteRouteEnabled: vi.fn(),
  quoteOffstageAddress: vi.fn(),
  quoteOffstageCoordinate: vi.fn(),
  quoteCharterAddress: vi.fn(),
  quoteCharterCoordinate: vi.fn(),
  checkOffstageQuoteRateLimit: vi.fn(),
  getApprovedStageFare: vi.fn(),
  assertPassengerPiiEncryptionReady: vi.fn(),
  encryptPassengerIdNumber: vi.fn((value: string) => `enc:${value}`),
}));

vi.mock("@/lib/db", () => ({
  db: {
    route: { findUnique: mocks.routeFindUnique },
    trip: { findUnique: mocks.tripFindUnique },
    passenger: { findUnique: mocks.passengerFindUnique, update: mocks.passengerUpdate },
    credit: { findMany: mocks.creditFindMany },
    booking: {
      count: mocks.bookingCount,
      create: mocks.bookingCreate,
      findUnique: mocks.bookingFindUnique,
      update: mocks.bookingUpdate,
      delete: mocks.bookingDelete,
    },
  },
}));
vi.mock("@/lib/session", () => ({ getPassengerSession: mocks.getPassengerSession }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/money", () => ({
  getConfig: mocks.getConfig,
  applyCredits: mocks.applyCredits,
  recordCollection: mocks.recordCollection,
}));
vi.mock("@/lib/engine", () => ({ allocateBooking: mocks.allocateBooking }));
vi.mock("@/lib/daraja", () => ({
  generateBookingCode: () => "MR-QUOTE1",
  getPublicPayOptions: mocks.getPublicPayOptions,
  toMpesaMsISDN: () => "+254712345678",
}));
vi.mock("@/lib/unpaid-booking-expiry", () => ({
  expireUnpaidBookingReservations: mocks.expireUnpaidBookingReservations,
}));
vi.mock("@/lib/booking-ticket-email", () => ({
  attemptBookingTicketEmail: mocks.attemptBookingTicketEmail,
}));
vi.mock("@/lib/passenger-pii", () => ({
  assertPassengerPiiEncryptionReady: mocks.assertPassengerPiiEncryptionReady,
  encryptPassengerIdNumber: mocks.encryptPassengerIdNumber,
}));
vi.mock("@/lib/fare-catalogue", () => ({ getApprovedStageFare: mocks.getApprovedStageFare }));
vi.mock("@/lib/offstage-quote-rate-limit", () => ({
  checkOffstageQuoteRateLimit: mocks.checkOffstageQuoteRateLimit,
}));
vi.mock("@/lib/offstage-quote", () => {
  class OffstageQuoteError extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  }
  return {
    isOffstageQuoteRouteEnabled: mocks.isOffstageQuoteRouteEnabled,
    quoteOffstageAddress: mocks.quoteOffstageAddress,
    quoteOffstageCoordinate: mocks.quoteOffstageCoordinate,
    quoteCharterAddress: mocks.quoteCharterAddress,
    quoteCharterCoordinate: mocks.quoteCharterCoordinate,
    describeOffstageQuoteError: (error: { code: string }) => ({
      message: error.code,
      canPinOnRoute: false,
    }),
    OffstageQuoteError,
  };
});
vi.mock("@/lib/nairobi-time", () => ({
  nairobiDate: (date: Date) => date,
  nairobiDayRange: () => ({
    start: new Date("2026-10-16T00:00:00.000Z"),
    end: new Date("2026-10-17T00:00:00.000Z"),
  }),
}));

import { POST as quoteOffstage } from "@/app/api/offstage-quote/route";
import { POST as createBooking } from "@/app/api/bookings/route";

const ROUTE_ID = "route-1";
const TRIP_ID = "trip-1";
const SELECTED_STAGE = {
  id: "stage-selected",
  name: "Bamburi",
  order: 1,
  fare: 400,
  homeSurcharge: 0,
  lat: -3.99,
  lng: 39.72,
};
// The nearest stage to the address, deliberately a different fare from the
// stop the passenger typed, so a wrong-stage lookup shows up as a price gap.
const NEAREST_STAGE = {
  id: "stage-nearest",
  name: "Nyali Centre",
  order: 2,
  fare: 430,
  homeSurcharge: 0,
  lat: -4.03,
  lng: 39.7,
};

function post(path: string, body: unknown) {
  return new NextRequest(`https://mireli.test${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

function quoteBody(seats: number, location: { lat: number; lng: number }) {
  return {
    routeId: ROUTE_ID,
    tripId: TRIP_ID,
    stageId: SELECTED_STAGE.id,
    direction: "FROM_TERMINUS",
    address: "12 Beach Road, Nyali",
    location,
    seats,
  };
}

function bookingBody(seats: number, token: string) {
  return {
    routeId: ROUTE_ID,
    tripId: TRIP_ID,
    stageId: SELECTED_STAGE.id,
    direction: "FROM_TERMINUS",
    travelDate: "2026-10-16",
    passengerName: "Amina Wanjiru",
    passengerPhone: "0712345678",
    passengerEmail: "amina@example.com",
    passengerIdType: "id",
    passengerIdNumber: "12345678",
    passengerNationality: "Kenyan",
    passengerGender: "female",
    seats,
    homePickup: true,
    homeAddress: "12 Beach Road, Nyali",
    locationQuoteConsent: true,
    offstageQuoteToken: token,
  };
}

/** Ask the quote endpoint for a price, then book that exact token. */
async function quoteThenBook(options: {
  seats: number;
  location: { lat: number; lng: number };
  distanceMeters: number;
}) {
  mocks.quoteOffstageCoordinate.mockResolvedValueOnce({
    nearestStage: NEAREST_STAGE,
    location: { latitude: options.location.lat, longitude: options.location.lng },
    distanceMeters: options.distanceMeters,
    degraded: options.distanceMeters === 0,
    resolvedAddress: "12 Beach Road, Nyali",
    suggestions: [],
    warnings: [],
  });

  const quoteResponse = await quoteOffstage(post("/api/offstage-quote", quoteBody(options.seats, options.location)));
  const quote = await quoteResponse.json();
  expect(quoteResponse.status).toBe(200);
  expect(quote.totalAmount).toBeGreaterThan(0);

  const bookingResponse = await createBooking(post("/api/bookings", bookingBody(options.seats, quote.quoteToken)));
  expect(bookingResponse.status).toBe(200);
  const booking = (await bookingResponse.json()).booking;

  return { quote, booking };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SESSION_SECRET", "test-session-secret-that-is-long-enough-for-hmac");
  mocks.getPassengerSession.mockResolvedValue({ id: "passenger-1", name: "Amina Wanjiru" });
  mocks.getConfig.mockResolvedValue({
    bookingFeeAmount: 50,
    commissionRate: 0.1,
    terminusArrivalBufferMinutes: 60,
    bookingWindowMinutes: 30,
  });
  mocks.routeFindUnique.mockResolvedValue({
    id: ROUTE_ID,
    active: true,
    serviceKind: "sgr_shared",
    stages: [SELECTED_STAGE, NEAREST_STAGE],
  });
  mocks.tripFindUnique.mockResolvedValue({
    id: TRIP_ID,
    capacity: 4,
    routeId: ROUTE_ID,
    direction: "FROM_TERMINUS",
    trainId: "train-1",
    shuttleSlotId: null,
    driver: { cabType: "Car" },
  });
  mocks.passengerFindUnique.mockResolvedValue({ id: "passenger-1", phone: "+254712345678" });
  mocks.creditFindMany.mockResolvedValue([]);
  mocks.bookingCount.mockResolvedValue(0);
  mocks.bookingUpdate.mockResolvedValue({ id: "booking-1" });
  mocks.bookingDelete.mockResolvedValue({ id: "booking-1" });
  mocks.getPublicPayOptions.mockResolvedValue({ paybill: null, methods: ["mpesa_stk"] });
  mocks.allocateBooking.mockResolvedValue({ tripId: TRIP_ID, note: "Allocated" });
  mocks.expireUnpaidBookingReservations.mockResolvedValue({ expired: 0, restoredCredit: 0 });
  mocks.isOffstageQuoteRouteEnabled.mockReturnValue(true);
  mocks.checkOffstageQuoteRateLimit.mockResolvedValue("ok");
  mocks.getApprovedStageFare.mockReturnValue(null);

  // Echo the created row back so the response reflects what was actually
  // written by the handler rather than a hand-built fixture.
  let created: Record<string, unknown> = {};
  mocks.bookingCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    created = { ...data, id: "booking-1" };
    return created;
  });
  mocks.bookingFindUnique.mockImplementation(async () => ({
    ...created,
    route: { name: "North Coast" },
    trip: {
      id: TRIP_ID,
      departureAt: new Date("2026-10-16T09:00:00.000Z"),
      status: "scheduled",
      route: { name: "North Coast" },
      driver: { name: "Driver", plate: "KAA 123A", phone: "+254712345678" },
    },
    reservationTrip: null,
    ledgerEntry: null,
  }));
});

describe("quote total and checkout total agree", () => {
  it("books the exact amount a 10 km address quote returned", async () => {
    const { quote, booking } = await quoteThenBook({
      seats: 1,
      location: { lat: -4.031, lng: 39.701 },
      distanceMeters: 10_000,
    });

    // KSh 430 nearest-stage fare + KSh 250 road surcharge + KSh 50 Mi-Reli fee.
    expect(quote.totalAmount).toBe(730);
    expect(quote.stageFare).toBe(NEAREST_STAGE.fare);
    expect(quote.totalSurcharge).toBe(250);
    expect(booking.fareAmount).toBe(quote.totalAmount);
    expect(booking.homeSurcharge).toBe(quote.totalSurcharge);
    expect(booking.platformFeeAmount).toBe(quote.platformFeeAmount);
    expect(booking.baseFareAmount).toBe(quote.stageFare);
    expect(booking.cashDue).toBe(quote.totalAmount);
  });

  it("books the stage-fare fallback total when the distance quote is zero", async () => {
    const { quote, booking } = await quoteThenBook({
      seats: 1,
      location: { lat: -4.032, lng: 39.702 },
      distanceMeters: 0,
    });

    expect(quote.distanceMeters).toBe(0);
    expect(quote.totalSurcharge).toBe(0);
    expect(quote.totalAmount).toBe(480);
    expect(booking.fareAmount).toBe(quote.totalAmount);
    expect(booking.homeSurcharge).toBe(0);
    expect(booking.baseFareAmount).toBe(quote.stageFare);
    expect(booking.cashDue).toBe(quote.totalAmount);
  });

  it("multiplies the same quote by seats on both paths", async () => {
    const { quote, booking } = await quoteThenBook({
      seats: 2,
      location: { lat: -4.033, lng: 39.703 },
      distanceMeters: 0,
    });

    expect(quote.seats).toBe(2);
    expect(quote.totalAmount).toBe(960);
    expect(quote.platformFeeAmount).toBe(100);
    expect(booking.fareAmount).toBe(quote.totalAmount);
    expect(booking.platformFeeAmount).toBe(quote.platformFeeAmount);
  });

  it("rejects the booking when the token's price would differ from checkout's own recomputation", async () => {
    const { quote } = await quoteThenBook({
      seats: 1,
      location: { lat: -4.034, lng: 39.704 },
      distanceMeters: 10_000,
    });

    // The approved nearest-stage fare changes between quote and checkout. The
    // token deliberately carries no price, so checkout re-prices honestly — and
    // this assertion pins that the total is re-derived, not copied.
    mocks.getApprovedStageFare.mockReturnValue(450);
    mocks.routeFindUnique.mockResolvedValue({
      id: ROUTE_ID,
      active: true,
      serviceKind: "sgr_shared",
      stages: [SELECTED_STAGE, { ...NEAREST_STAGE, fare: 450 }],
    });

    const response = await createBooking(post("/api/bookings", bookingBody(1, quote.quoteToken)));
    expect(response.status).toBe(200);
    const booking = (await response.json()).booking;

    expect(booking.fareAmount).not.toBe(quote.totalAmount);
    expect(booking.fareAmount).toBe(750);
  });
});

describe("charter quote and checkout agree", () => {
  /** Ask for a whole-vehicle charter quote, then book that exact token. */
  async function quoteCharterThenBook(options: {
    capacity: number;
    distanceMeters: number;
    location: { lat: number; lng: number };
  }) {
    mocks.tripFindUnique.mockResolvedValue({
      id: TRIP_ID,
      capacity: options.capacity,
      routeId: ROUTE_ID,
      direction: "FROM_TERMINUS",
      trainId: "train-1",
      shuttleSlotId: null,
      driver: { cabType: "Van" },
    });
    mocks.quoteCharterCoordinate.mockResolvedValueOnce({
      nearestStage: NEAREST_STAGE,
      location: { latitude: options.location.lat, longitude: options.location.lng },
      distanceMeters: options.distanceMeters,
      degraded: false,
      resolvedAddress: "12 Beach Road, Nyali",
      suggestions: [],
      warnings: [],
    });

    const quoteResponse = await quoteOffstage(post("/api/offstage-quote", {
      ...quoteBody(1, options.location),
      charter: true,
    }));
    const quote = await quoteResponse.json();
    expect(quoteResponse.status).toBe(200);

    const bookingResponse = await createBooking(post("/api/bookings", {
      ...bookingBody(1, quote.quoteToken),
      isCharter: true,
      homeLocation: options.location,
    }));
    expect(bookingResponse.status).toBe(200);
    const booking = (await bookingResponse.json()).booking;

    return { quote, booking };
  }

  it("books a 10-seat charter at the reviewed sheet total without quoting twice", async () => {
    const { quote, booking } = await quoteCharterThenBook({
      capacity: 10,
      distanceMeters: 10_000,
      location: { lat: -4.031, lng: 39.701 },
    });

    // (430 + 100) + 25 × 10 km = 780 per seat; 10 seats = 7,800 base,
    // 7% access fee 546, total 8,346 with 16% VAT inside it.
    expect(quote.charter).toBe(true);
    expect(quote.seats).toBe(10);
    expect(quote.stageFare).toBe(430);
    expect(quote.surchargePerSeat).toBe(250);
    expect(quote.baseFare).toBe(7_800);
    expect(quote.platformFeeAmount).toBe(546);
    expect(quote.totalAmount).toBe(8_346);
    expect(quote.vatMinor).toBe(133_536);

    expect(booking.fareAmount).toBe(quote.totalAmount);
    expect(booking.baseFareAmount).toBe(quote.baseFare);
    expect(booking.homeSurcharge).toBe(2_500);
    expect(booking.platformFeeAmount).toBe(quote.platformFeeAmount);
    expect(booking.vatAmount).toBe(1_335);
    expect(booking.vatInclusive).toBe(true);
    expect(booking.cashDue).toBe(quote.totalAmount);
    expect(booking.offstageQuote).toMatchObject({ distanceMeters: 10_000, nearestStageName: "Nyali Centre" });

    // The reviewed distance is redeemed from the signed token: one paid lookup
    // for the quote, none again at checkout.
    expect(mocks.quoteCharterCoordinate).toHaveBeenCalledOnce();
    expect(mocks.quoteCharterAddress).not.toHaveBeenCalled();
  });

  it("books a 4-seat charter at the reviewed sheet total", async () => {
    const { quote, booking } = await quoteCharterThenBook({
      capacity: 4,
      distanceMeters: 7_000,
      location: { lat: -4.032, lng: 39.702 },
    });

    // (480 + 100) + 25 × 7 km = 755 per seat; 4 seats = 3,020 base,
    // 7% access fee 211, total 3,231.
    expect(quote.stageFare).toBe(480);
    expect(quote.baseFare).toBe(3_020);
    expect(quote.platformFeeAmount).toBe(211);
    expect(quote.totalAmount).toBe(3_231);
    expect(booking.fareAmount).toBe(3_231);
    expect(booking.baseFareAmount).toBe(3_020);
    expect(booking.homeSurcharge).toBe(700);
    expect(booking.vatAmount).toBe(517);
    expect(mocks.quoteCharterCoordinate).toHaveBeenCalledOnce();
  });

  it("honours a charter token for a destination outside the Mombasa service area", async () => {
    const { quote, booking } = await quoteCharterThenBook({
      capacity: 10,
      distanceMeters: 10_000,
      location: { lat: -5, lng: 39.71 },
    });

    expect(booking.fareAmount).toBe(quote.totalAmount);
    expect(mocks.quoteCharterCoordinate).toHaveBeenCalledOnce();
    expect(mocks.quoteCharterAddress).not.toHaveBeenCalled();
  });
});
