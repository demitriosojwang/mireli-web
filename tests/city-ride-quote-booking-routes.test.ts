import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  type Rule = {
    id: string; service: string; version: number; status: string; active: boolean;
    parametersJson: string; currency: string; createdBy: string;
    approvedBy: string | null; approvedAt: Date | null;
    activatedBy: string | null; activatedAt: Date | null;
    note: string | null; createdAt: Date;
  };
  type Quote = {
    id: string; reference: string; service: string; ruleId: string; ruleVersion: number;
    parametersJson: string; currency: string; scheduledFor?: Date | null; distanceMeters: number;
    distanceChargeMinor: number; minimumApplied: boolean; driverFareMinor: number;
    accessFeeBeforeRoundingMinor: number; accessFeeMinor: number; totalMinor: number;
    status: string; validUntil: Date; createdAt: Date; confirmedAt: Date | null;
  };
  type Booking = {
    id: string; code: string; quoteId: string; passengerId: string;
    passengerName: string; passengerPhone: string; pickupLabel: string;
    pickupLat: number | null; pickupLng: number | null; dropoffLabel: string;
    dropoffLat: number | null; dropoffLng: number | null; distanceMeters: number;
    ruleId: string; ruleVersion: number; driverFareMinor: number; accessFeeMinor: number;
    totalMinor: number; currency: string; status: string; paymentStatus: string;
    driverId: string | null; paymentReference: string | null; paidAt: Date | null;
    completedAt: Date | null; cancelledAt: Date | null; createdAt: Date;
    idempotencyKey: string | null;
  };
  type Entry = { key: string; enabled: boolean; approvalStatus: string };
  type RuleWhere = { id?: string; service?: string; status?: string; active?: boolean };

  const pilot = {
    perKmRateMinor: 10_000,
    minimumDriverFareMinor: 25_000,
    accessFeeBps: 800,
    minimumAccessFeeMinor: 5_000,
    roundingIncrementMinor: 1_000,
  };
  const pilotJson = JSON.stringify(pilot);
  const madeRule = (): Rule => ({
    id: "rule-1",
    service: "city_ride",
    version: 1,
    status: "approved",
    active: true,
    parametersJson: pilotJson,
    currency: "KES",
    createdBy: "admin",
    approvedBy: "admin",
    approvedAt: new Date("2026-12-29T08:00:00Z"),
    activatedBy: "admin",
    activatedAt: new Date("2026-12-29T08:05:00Z"),
    note: null,
    createdAt: new Date("2026-12-29T08:00:00Z"),
  });

  const state = {
    entry: { key: "ride", enabled: true, approvalStatus: "approved" } as Entry,
    rules: [madeRule()],
    quotes: new Map<string, Quote>(),
    bookings: new Map<string, Booking>(),
    seq: 0,
    reset() {
      this.entry = { key: "ride", enabled: true, approvalStatus: "approved" };
      this.rules = [madeRule()];
      this.quotes = new Map<string, Quote>();
      this.bookings = new Map<string, Booking>();
      this.seq = 0;
    },
  };

  const catalogueFindUnique = async () => ({ ...state.entry });
  const fareRuleFindFirst = async (args: { where?: RuleWhere } = {}) => {
    const where = args.where ?? {};
    const hit = state.rules.find((rule) =>
      (where.service === undefined || rule.service === where.service) &&
      (where.status === undefined || rule.status === where.status) &&
      (where.active === undefined || rule.active === where.active));
    return hit ? { ...hit } : null;
  };
  const fareRuleFindUnique = async (args: { where: { id?: string } }) => {
    const hit = state.rules.find((rule) => rule.id === args.where.id);
    return hit ? { ...hit } : null;
  };
  const fareQuoteFindUnique = async (args: { where: { id?: string } }) => {
    const hit = args.where.id ? state.quotes.get(args.where.id) : undefined;
    return hit ? { ...hit } : null;
  };
  const fareQuoteCreate = async (args: { data: Record<string, unknown> }) => {
    state.seq += 1;
    const data = args.data;
    const row: Quote = {
      id: `quote-${String(state.seq).padStart(4, "0")}`,
      reference: data.reference as string,
      service: data.service as string,
      ruleId: data.ruleId as string,
      ruleVersion: data.ruleVersion as number,
      parametersJson: data.parametersJson as string,
      currency: data.currency as string,
      scheduledFor: (data.scheduledFor as Date | null | undefined) ?? null,
      distanceMeters: data.distanceMeters as number,
      distanceChargeMinor: data.distanceChargeMinor as number,
      minimumApplied: data.minimumApplied as boolean,
      driverFareMinor: data.driverFareMinor as number,
      accessFeeBeforeRoundingMinor: data.accessFeeBeforeRoundingMinor as number,
      accessFeeMinor: data.accessFeeMinor as number,
      totalMinor: data.totalMinor as number,
      status: data.status as string,
      validUntil: data.validUntil as Date,
      createdAt: new Date(),
      confirmedAt: null,
    };
    state.quotes.set(row.id, row);
    return { ...row };
  };
  const fareQuoteUpdateMany = async (args: {
    where: { id?: string; status?: string; validUntil?: { gt?: Date } };
    data?: { status?: string; confirmedAt?: Date };
  }) => {
    const row = args.where.id ? state.quotes.get(args.where.id) : undefined;
    if (!row) return { count: 0 };
    if (args.where.status !== undefined && row.status !== args.where.status) return { count: 0 };
    if (args.where.validUntil?.gt && !(row.validUntil > args.where.validUntil.gt)) return { count: 0 };
    Object.assign(row, args.data ?? {});
    return { count: 1 };
  };
  const bookingFindUnique = async (args: { where: { id?: string; idempotencyKey?: string } }) => {
    for (const booking of state.bookings.values()) {
      if (args.where.id !== undefined && booking.id === args.where.id) return { ...booking };
      if (args.where.idempotencyKey !== undefined && booking.idempotencyKey === args.where.idempotencyKey) {
        return { ...booking };
      }
    }
    return null;
  };
  const bookingFindMany = async (args: { where?: { passengerId?: string } } = {}) =>
    [...state.bookings.values()]
      .filter((booking) => args.where?.passengerId === undefined || booking.passengerId === args.where.passengerId)
      .map((booking) => ({ ...booking }));
  const bookingCreate = async (args: { data: Record<string, unknown> }) => {
    state.seq += 1;
    const data = args.data;
    const row: Booking = {
      id: `crb-${String(state.seq).padStart(4, "0")}`,
      code: data.code as string,
      quoteId: data.quoteId as string,
      passengerId: data.passengerId as string,
      passengerName: data.passengerName as string,
      passengerPhone: data.passengerPhone as string,
      pickupLabel: data.pickupLabel as string,
      pickupLat: (data.pickupLat as number | null | undefined) ?? null,
      pickupLng: (data.pickupLng as number | null | undefined) ?? null,
      dropoffLabel: data.dropoffLabel as string,
      dropoffLat: (data.dropoffLat as number | null | undefined) ?? null,
      dropoffLng: (data.dropoffLng as number | null | undefined) ?? null,
      distanceMeters: data.distanceMeters as number,
      ruleId: data.ruleId as string,
      ruleVersion: data.ruleVersion as number,
      driverFareMinor: data.driverFareMinor as number,
      accessFeeMinor: data.accessFeeMinor as number,
      totalMinor: data.totalMinor as number,
      currency: data.currency as string,
      status: "awaiting_payment",
      paymentStatus: "unpaid",
      driverId: null,
      paymentReference: null,
      paidAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: new Date(),
      idempotencyKey: (data.idempotencyKey as string | null | undefined) ?? null,
    };
    state.bookings.set(row.id, row);
    return { ...row };
  };

  const tx = {
    $queryRaw: async () => [],
    $executeRaw: async () => 0,
    serviceCatalogueEntry: { findUnique: catalogueFindUnique },
    fareRule: { findFirst: fareRuleFindFirst, findUnique: fareRuleFindUnique },
    fareQuote: { findUnique: fareQuoteFindUnique, updateMany: fareQuoteUpdateMany, create: fareQuoteCreate },
    cityRideBooking: { findUnique: bookingFindUnique, create: bookingCreate, findMany: bookingFindMany },
  };
  const db = {
    ...tx,
    $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
  };

  return {
    state,
    db,
    getPassengerSession: vi.fn(),
    audit: vi.fn(),
    enforceRateLimit: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/city-rides/rate-limit", () => ({ enforceCityRideRateLimit: h.enforceRateLimit }));
vi.mock("@/lib/session", () => ({
  getPassengerSession: h.getPassengerSession,
  normalizePhone: (value: string) => {
    const digits = value.replace(/\D/g, "");
    if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
    return null;
  },
}));

import { POST as postQuote } from "@/app/api/city-rides/quote/route";
import { GET as getBookings, POST as postBooking } from "@/app/api/city-rides/bookings/route";

function jsonRequest(url: string, body: unknown, method = "POST") {
  return new Request(url, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "127.0.0.1" },
    body: JSON.stringify(body),
  });
}

function bookingPayload(quoteId: string, idempotencyKey: string) {
  return {
    quoteId,
    passengerName: "Test Passenger",
    passengerPhone: "0712345678",
    pickupLabel: "Nyali",
    dropoffLabel: "Airport",
    idempotencyKey,
  };
}

async function issueQuote() {
  const response = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", { distanceKm: 7 }));
  expect(response.status).toBe(201);
  return (await response.json()).quote as { id: string; totalMinor: number };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.reset();
  h.audit.mockResolvedValue(undefined);
  h.enforceRateLimit.mockResolvedValue(true);
  h.getPassengerSession.mockResolvedValue({ id: "passenger-1", role: "passenger" });
});

describe("City Ride quote and booking HTTP path", () => {
  it("quotes 7 km on an approved active tariff when ride is approved and enabled", async () => {
    const response = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", { distanceKm: 7 }));
    expect(response.status).toBe(201);
    const { quote } = await response.json();
    expect(quote).toMatchObject({
      reference: expect.stringMatching(/^CRQ-/),
      service: "city_ride",
      ruleId: "rule-1",
      ruleVersion: 1,
      currency: "KES",
      distanceMeters: 7_000,
      distanceChargeMinor: 70_000,
      minimumApplied: false,
      driverFareMinor: 70_000,
      accessFeeBeforeRoundingMinor: 5_600,
      accessFeeMinor: 6_000,
      totalMinor: 76_000,
      status: "quoted",
    });
    expect(new Date(quote.validUntil).getTime()).toBeGreaterThan(Date.now());
    expect(h.state.quotes.size).toBe(1);
    expect(h.state.quotes.get(quote.id)).toMatchObject({ status: "quoted", totalMinor: 76_000 });
  });

  it("keeps quotes closed until the ride catalogue entry is approved and enabled", async () => {
    h.state.entry = { key: "ride", enabled: false, approvalStatus: "approved" };
    const disabled = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", { distanceKm: 7 }));
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    h.state.entry = { key: "ride", enabled: true, approvalStatus: "draft" };
    const draft = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", { distanceKm: 7 }));
    expect(draft.status).toBe(503);
    expect(await draft.json()).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(h.state.quotes.size).toBe(0);
  });

  it("quotes a Reserve ride when the reserve catalogue entry is approved and enabled", async () => {
    h.state.entry = { key: "reserve", enabled: true, approvalStatus: "approved" };
    const when = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const response = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "reserve",
      scheduledFor: when,
    }));
    expect(response.status).toBe(201);
    const { quote } = await response.json();
    expect(quote).toMatchObject({ service: "city_ride", totalMinor: 76_000 });
    expect(quote.scheduledFor).toBe(when);
  });

  it("prices an Executive quote on its own approved tariff, never the City Ride rate", async () => {
    h.state.entry = { key: "executive", enabled: true, approvalStatus: "approved" };
    const cityRule = h.state.rules[0];
    h.state.rules.push({
      ...cityRule,
      id: "rule-exec-1",
      service: "executive",
      parametersJson: JSON.stringify({
        perKmRateMinor: 20_000, minimumDriverFareMinor: 50_000, accessFeeBps: 800,
        minimumAccessFeeMinor: 5_000, roundingIncrementMinor: 1_000,
      }),
    });
    const response = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "executive",
    }));
    expect(response.status).toBe(201);
    const { quote } = await response.json();
    // 7 km × KSh 200 = KSh 1,400 driver + 8% (KSh 112 → rounded KSh 120) = KSh 1,520
    expect(quote).toMatchObject({ service: "executive", driverFareMinor: 140_000, totalMinor: 152_000 });
  });

  it("keeps Executive closed until the executive catalogue entry is approved and enabled", async () => {
    h.state.entry = { key: "executive", enabled: false, approvalStatus: "approved" };
    const response = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "executive",
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("rejects a Reserve quote with no pickup time or one inside the minimum lead window", async () => {
    h.state.entry = { key: "reserve", enabled: true, approvalStatus: "approved" };
    const missing = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "reserve",
    }));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "INVALID_SCHEDULE" });

    const tooSoon = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "reserve",
      scheduledFor: new Date(Date.now() + 5 * 60_000).toISOString(),
    }));
    expect(tooSoon.status).toBe(400);
    expect(await tooSoon.json()).toMatchObject({ code: "RESERVE_TOO_SOON" });
  });

  it("keeps Reserve closed until the reserve catalogue entry is approved and enabled", async () => {
    h.state.entry = { key: "reserve", enabled: false, approvalStatus: "approved" };
    const when = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    const disabled = await postQuote(jsonRequest("https://mireli.test/api/city-rides/quote", {
      distanceKm: 7,
      service: "reserve",
      scheduledFor: when,
    }));
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  it("books the quote with its snapshot and returns the first booking on an idempotent retry", async () => {
    const quote = await issueQuote();
    const payload = bookingPayload(quote.id, "idem-route-0001");

    const first = await postBooking(jsonRequest("https://mireli.test/api/city-rides/bookings", payload));
    expect(first.status).toBe(201);
    const { booking } = await first.json();
    expect(booking).toMatchObject({
      quoteId: quote.id,
      passengerId: "passenger-1",
      passengerName: "Test Passenger",
      passengerPhone: "254712345678",
      pickup: { label: "Nyali", lat: null, lng: null },
      dropoff: { label: "Airport", lat: null, lng: null },
      distanceMeters: 7_000,
      ruleId: "rule-1",
      ruleVersion: 1,
      driverFareMinor: 70_000,
      accessFeeMinor: 6_000,
      totalMinor: 76_000,
      currency: "KES",
      status: "awaiting_payment",
      paymentStatus: "unpaid",
    });
    expect(h.state.quotes.get(quote.id)).toMatchObject({ status: "confirmed" });
    expect(h.state.bookings.size).toBe(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "city_ride.booking.create",
      actorId: "passenger-1",
      entityId: booking.id,
    }));

    const retry = await postBooking(jsonRequest("https://mireli.test/api/city-rides/bookings", payload));
    expect(retry.status).toBe(201);
    expect((await retry.json()).booking.id).toBe(booking.id);
    expect(h.state.bookings.size).toBe(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("rejects an expired quote without creating a booking", async () => {
    const quote = await issueQuote();
    const stored = h.state.quotes.get(quote.id);
    expect(stored).toBeDefined();
    if (stored) stored.validUntil = new Date(Date.now() - 1_000);

    const response = await postBooking(jsonRequest(
      "https://mireli.test/api/city-rides/bookings",
      bookingPayload(quote.id, "idem-expired-0001"),
    ));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "QUOTE_EXPIRED" });
    expect(h.state.bookings.size).toBe(0);
    expect(h.state.quotes.get(quote.id)?.status).toBe("quoted");
  });

  it("rejects double-booking the same quote with a new idempotency key", async () => {
    const quote = await issueQuote();
    const first = await postBooking(jsonRequest(
      "https://mireli.test/api/city-rides/bookings",
      bookingPayload(quote.id, "idem-double-0001"),
    ));
    expect(first.status).toBe(201);

    const second = await postBooking(jsonRequest(
      "https://mireli.test/api/city-rides/bookings",
      bookingPayload(quote.id, "idem-double-0002"),
    ));
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: "QUOTE_ALREADY_USED" });
    expect(h.state.bookings.size).toBe(1);
  });

  it("requires sign-in for booking creation and listing, and lists only the signed-in passenger's bookings", async () => {
    h.getPassengerSession.mockResolvedValue(null);
    const unauthCreate = await postBooking(jsonRequest(
      "https://mireli.test/api/city-rides/bookings",
      bookingPayload("quote-0001", "idem-unauth-0001"),
    ));
    expect(unauthCreate.status).toBe(401);
    expect(await unauthCreate.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    const unauthList = await getBookings();
    expect(unauthList.status).toBe(401);

    h.getPassengerSession.mockResolvedValue({ id: "passenger-1", role: "passenger" });
    const quote = await issueQuote();
    const created = await postBooking(jsonRequest(
      "https://mireli.test/api/city-rides/bookings",
      bookingPayload(quote.id, "idem-list-0001"),
    ));
    const booking = (await created.json()).booking;

    const listed = await getBookings();
    expect(listed.status).toBe(200);
    expect((await listed.json()).bookings).toEqual([expect.objectContaining({ id: booking.id })]);

    h.getPassengerSession.mockResolvedValue({ id: "other-passenger", role: "passenger" });
    const other = await getBookings();
    expect(other.status).toBe(200);
    expect((await other.json()).bookings).toEqual([]);
  });
});
