import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  catalogueFindUnique: vi.fn(),
  bookingFindUnique: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    serviceCatalogueEntry: { findUnique: mocks.catalogueFindUnique },
    cityRideBooking: { findUnique: mocks.bookingFindUnique },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/session", () => ({
  normalizePhone: (value: string) => {
    const digits = value.replace(/\D/g, "");
    if (/^0(7|1)\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
    return null;
  },
}));

import { createCityRideBooking, createCityRideQuote } from "@/lib/city-rides/service";

const now = new Date("2026-12-29T10:00:00+03:00");
const pilotJson = JSON.stringify({
  perKmRateMinor: 10_000,
  minimumDriverFareMinor: 25_000,
  accessFeeBps: 800,
  minimumAccessFeeMinor: 5_000,
  roundingIncrementMinor: 1_000,
});
const rule = {
  id: "rule-1",
  service: "city_ride",
  version: 2,
  status: "approved",
  active: true,
  parametersJson: pilotJson,
  currency: "KES",
  createdBy: "admin",
  approvedBy: "admin",
  approvedAt: now,
  activatedBy: "admin",
  activatedAt: now,
  note: null,
  createdAt: now,
};
const quote = {
  id: "quote-0001",
  reference: "CRQ-TEST0001",
  service: "city_ride",
  ruleId: "rule-1",
  ruleVersion: 2,
  parametersJson: pilotJson,
  currency: "KES",
  distanceMeters: 7_000,
  distanceChargeMinor: 70_000,
  minimumApplied: false,
  driverFareMinor: 70_000,
  accessFeeBeforeRoundingMinor: 5_600,
  accessFeeMinor: 6_000,
  totalMinor: 76_000,
  status: "quoted",
  validUntil: new Date(now.getTime() + 15 * 60_000),
  createdAt: now,
  confirmedAt: null,
};
const booking = {
  id: "crb-1",
  code: "CR-TEST01",
  quoteId: "quote-0001",
  passengerId: "passenger-1",
  passengerName: "Test Passenger",
  passengerPhone: "254712345678",
  pickupLabel: "Nyali",
  pickupLat: null,
  pickupLng: null,
  dropoffLabel: "Airport",
  dropoffLat: null,
  dropoffLng: null,
  distanceMeters: 7_000,
  ruleId: "rule-1",
  ruleVersion: 2,
  driverFareMinor: 70_000,
  accessFeeMinor: 6_000,
  totalMinor: 76_000,
  currency: "KES",
  status: "awaiting_payment",
  paymentStatus: "unpaid",
  driverId: null,
  paymentReference: null,
  paidAt: null,
  completedAt: null,
  cancelledAt: null,
  createdAt: now,
};

function openCatalogue() {
  return { key: "ride", enabled: true, approvalStatus: "approved" };
}

function txFixture(overrides: {
  quote?: Partial<typeof quote> | null;
  rule?: Partial<typeof rule> | null;
  existingByKey?: typeof booking | null;
  claimCount?: number;
  catalogue?: Record<string, unknown> | null;
} = {}) {
  const quoteRow = overrides.quote === null ? null : { ...quote, ...overrides.quote };
  const ruleRow = overrides.rule === null ? null : { ...rule, ...overrides.rule };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    fareRule: {
      findFirst: vi.fn(async () => ruleRow),
      findUnique: vi.fn(async () => ruleRow),
    },
    fareQuote: {
      findUnique: vi.fn(async () => quoteRow),
      updateMany: vi.fn(async () => ({ count: overrides.claimCount ?? 1 })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...quote, ...data, id: "quote-new", createdAt: now, confirmedAt: null,
      })),
    },
    serviceCatalogueEntry: {
      findUnique: vi.fn(async () => overrides.catalogue === undefined ? openCatalogue() : overrides.catalogue),
      findMany: vi.fn(async () => []),
      update: vi.fn(),
    },
    cityRideBooking: {
      findUnique: vi.fn(async () => overrides.existingByKey ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        ...booking, ...data, id: "crb-new", createdAt: now,
      })),
    },
  };
  return tx;
}

const bookingInput = {
  quoteId: "quote-0001",
  passengerName: "Test Passenger",
  passengerPhone: "0712345678",
  pickupLabel: "Nyali",
  dropoffLabel: "Airport",
  passengerId: "passenger-1",
  now,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.audit.mockResolvedValue(undefined);
  mocks.catalogueFindUnique.mockResolvedValue({ key: "ride", enabled: true, approvalStatus: "approved" });
  mocks.bookingFindUnique.mockResolvedValue(null);
});

describe("City Ride quote creation", () => {
  it("stores one immutable quote snapshot from the active approved rule", async () => {
    const tx = txFixture();
    mocks.transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    const result = await createCityRideQuote({ distanceKm: 7, now });
    expect(result).toMatchObject({
      reference: expect.stringMatching(/^CRQ-/),
      ruleVersion: 2,
      driverFareMinor: 70_000,
      accessFeeMinor: 6_000,
      totalMinor: 76_000,
    });
    expect(result.validUntil).toBe(new Date(now.getTime() + 15 * 60_000).toISOString());
    expect(tx.fareQuote.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        service: "city_ride",
        ruleId: "rule-1",
        ruleVersion: 2,
        parametersJson: pilotJson,
        distanceMeters: 7_000,
        totalMinor: 76_000,
        status: "quoted",
      }),
    }));
    // Shared rule lock is taken before reading the active tariff.
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it("stays closed until the ride service is approved and enabled", async () => {
    mocks.catalogueFindUnique.mockResolvedValue(null);
    await expect(createCityRideQuote({ distanceKm: 7, now })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    mocks.catalogueFindUnique.mockResolvedValue({ key: "ride", enabled: false, approvalStatus: "approved" });
    await expect(createCityRideQuote({ distanceKm: 7, now })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    mocks.catalogueFindUnique.mockResolvedValue({ key: "ride", enabled: true, approvalStatus: "draft" });
    await expect(createCityRideQuote({ distanceKm: 7, now })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("refuses when no approved active rule exists or the stored tariff is corrupt", async () => {
    const noRule = txFixture({ rule: null });
    mocks.transaction.mockImplementation(async (work: (client: typeof noRule) => unknown) => work(noRule));
    await expect(createCityRideQuote({ distanceKm: 7, now })).rejects.toMatchObject({ code: "TARIFF_UNAVAILABLE" });

    const corrupt = txFixture({ rule: { parametersJson: "{}" } });
    mocks.transaction.mockImplementation(async (work: (client: typeof corrupt) => unknown) => work(corrupt));
    await expect(createCityRideQuote({ distanceKm: 7, now })).rejects.toMatchObject({ code: "TARIFF_INVALID" });
  });
});

describe("City Ride booking transaction", () => {
  it("requires a signed-in passenger so every booking can be paid", async () => {
    await expect(createCityRideBooking({ ...bookingInput, passengerId: "" }))
      .rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("locks rules and the quote row, claims the quote once and copies the quoted figures", async () => {
    const tx = txFixture();
    mocks.transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    const created = await createCityRideBooking({ ...bookingInput, idempotencyKey: "idem-key-12345" });
    expect(created).toMatchObject({
      id: "crb-new",
      passengerId: "passenger-1",
      driverFareMinor: 70_000,
      accessFeeMinor: 6_000,
      totalMinor: 76_000,
      currency: "KES",
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.fareQuote.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "quote-0001", status: "quoted", validUntil: { gt: now } },
      data: { status: "confirmed", confirmedAt: now },
    }));
    expect(tx.cityRideBooking.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        quoteId: "quote-0001",
        passengerId: "passenger-1",
        passengerPhone: "254712345678",
        driverFareMinor: 70_000,
        accessFeeMinor: 6_000,
        totalMinor: 76_000,
        idempotencyKey: "idem-key-12345",
      }),
    }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "city_ride.booking.create",
      actorId: "passenger-1",
      entityId: "crb-new",
    }));
  });

  it("returns the same booking for an idempotent retry and rejects another passenger's key", async () => {
    mocks.bookingFindUnique.mockResolvedValue(booking);
    const replay = await createCityRideBooking({ ...bookingInput, idempotencyKey: "idem-key-12345" });
    expect(replay.id).toBe("crb-1");
    expect(mocks.transaction).not.toHaveBeenCalled();

    mocks.bookingFindUnique.mockResolvedValue({ ...booking, passengerId: "other-passenger" });
    await expect(createCityRideBooking({ ...bookingInput, idempotencyKey: "idem-key-12345" }))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("returns the first booking when a concurrent retry wins the quote lock first", async () => {
    const tx = txFixture({ existingByKey: booking });
    mocks.transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    const replay = await createCityRideBooking({ ...bookingInput, idempotencyKey: "idem-key-12345" });
    expect(replay.id).toBe("crb-1");
    expect(tx.fareQuote.updateMany).not.toHaveBeenCalled();
    expect(tx.cityRideBooking.create).not.toHaveBeenCalled();
  });

  it("rejects a used or expired quote and a changed tariff without creating a booking", async () => {
    const used = txFixture({ quote: { status: "confirmed" } });
    mocks.transaction.mockImplementation(async (work: (client: typeof used) => unknown) => work(used));
    await expect(createCityRideBooking(bookingInput)).rejects.toMatchObject({ code: "QUOTE_ALREADY_USED" });
    expect(used.cityRideBooking.create).not.toHaveBeenCalled();

    const expired = txFixture({ quote: { validUntil: new Date(now.getTime() - 1) } });
    mocks.transaction.mockImplementation(async (work: (client: typeof expired) => unknown) => work(expired));
    await expect(createCityRideBooking(bookingInput)).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });

    const changed = txFixture({ rule: { active: false } });
    mocks.transaction.mockImplementation(async (work: (client: typeof changed) => unknown) => work(changed));
    await expect(createCityRideBooking(bookingInput)).rejects.toMatchObject({ code: "TARIFF_CHANGED" });
    expect(changed.cityRideBooking.create).not.toHaveBeenCalled();
  });

  it("treats a lost claim as already used, not as a new booking", async () => {
    const tx = txFixture({ claimCount: 0 });
    mocks.transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    await expect(createCityRideBooking(bookingInput)).rejects.toMatchObject({ code: "QUOTE_ALREADY_USED" });
    expect(tx.cityRideBooking.create).not.toHaveBeenCalled();
  });

  it("rejects booking when the ride service is closed after the quote was issued", async () => {
    const tx = txFixture({ catalogue: { key: "ride", enabled: false, approvalStatus: "approved" } });
    mocks.transaction.mockImplementation(async (work: (client: typeof tx) => unknown) => work(tx));
    await expect(createCityRideBooking(bookingInput)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(tx.fareQuote.updateMany).not.toHaveBeenCalled();
    expect(tx.cityRideBooking.create).not.toHaveBeenCalled();
  });
});
