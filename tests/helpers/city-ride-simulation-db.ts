/**
 * SIMULATION HELPER — in-memory stand-in for the City Ride Prisma tables.
 * Used only by tests marked "SIMULATION". No database, provider or real money.
 */
type FakeBooking = {
  id: string; code: string; quoteId: string; passengerId: string | null;
  passengerName: string; passengerPhone: string; pickupLabel: string;
  pickupLat: number | null; pickupLng: number | null;
  dropoffLabel: string; dropoffLat: number | null; dropoffLng: number | null;
  distanceMeters: number; ruleId: string; ruleVersion: number;
  driverFareMinor: number; accessFeeMinor: number; totalMinor: number;
  currency: string; status: string; paymentStatus: string; driverId: string | null;
  paymentReference: string | null; paidAt: Date | null; completedAt: Date | null;
  cancelledAt: Date | null; createdAt: Date;
};

type FakeMpesa = {
  id: string; bookingId: string | null; airportTransferId: string | null;
  cityRideBookingId: string | null; phone: string; amount: number;
  checkoutRequestId: string; merchantRequestId: string; mpesaReceipt: string | null;
  status: string; resultCode: string | null; resultDesc: string | null;
  createdAt: Date; confirmedAt: Date | null;
};

type FakeJournal = {
  id: string; reference: string; sourceKey: string; kind: string; cityRideBookingId: string | null;
  postings: { accountId: string; direction: string; amountMinor: number; driverId: string | null }[];
};

type FakeDriver = {
  id: string; status: string; rideService: string;
  application: { status: string; policyVersion: string; documents: { type: string; state: string; scanState: string; expiresAt: Date | null }[] };
};

export type CityRideSimulation = {
  db: Record<string, unknown>;
  state: {
    booking: FakeBooking;
    transactions: FakeMpesa[];
    journals: FakeJournal[];
    driver: FakeDriver;
    wallet: { driverId: string; availableMinor: number; reservedMinor: number; version: number } | null;
    counter: number;
  };
  addTransaction(overrides?: Partial<FakeMpesa>): FakeMpesa;
  reset(overrides?: { booking?: Partial<FakeBooking>; transactions?: Partial<FakeMpesa>[]; driver?: Partial<FakeDriver> }): void;
};

function matches(actual: unknown, condition: unknown): boolean {
  if (condition === undefined) return true;
  if (condition === null || typeof condition !== "object") return actual === condition;
  const record = condition as { in?: unknown[]; not?: unknown };
  if (Array.isArray(record.in)) return record.in.includes(actual);
  if ("not" in record) return actual !== record.not;
  return true;
}

function makeBooking(overrides: Partial<FakeBooking> = {}): FakeBooking {
  return {
    id: "crb-sim",
    code: "CR-SIM001",
    quoteId: "quote-sim",
    passengerId: "passenger-sim",
    passengerName: "Simulated Passenger",
    passengerPhone: "254712345678",
    pickupLabel: "Simulated pickup",
    pickupLat: null,
    pickupLng: null,
    dropoffLabel: "Simulated drop-off",
    dropoffLat: null,
    dropoffLng: null,
    distanceMeters: 7_000,
    ruleId: "rule-sim",
    ruleVersion: 1,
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
    createdAt: new Date("2026-12-29T09:00:00+03:00"),
    ...overrides,
  };
}

export function createCityRideSimulationDb(): CityRideSimulation {
  const state: CityRideSimulation["state"] = {
    booking: makeBooking(),
    transactions: [],
    journals: [],
    driver: { id: "driver-sim", status: "active", rideService: "all", application: { status: "approved", policyVersion: "", documents: [] } },
    wallet: null,
    counter: 0,
  };

  const db = {} as Record<string, unknown>;
  const tx = {
    $queryRaw: async () => [],
    cityRideBooking: {
      findFirst: async (args: { where?: Record<string, unknown> } = {}) => {
        const where = args.where ?? {};
        if (!matches(state.booking.id, where.id)) return null;
        if (!matches(state.booking.passengerId, where.passengerId)) return null;
        if (where.driverId !== undefined && state.booking.driverId !== where.driverId) return null;
        if (!matches(state.booking.status, where.status)) return null;
        if (!matches(state.booking.paymentStatus, where.paymentStatus)) return null;
        return { ...state.booking };
      },
      findUnique: async (args: { where: { id?: string } }) => {
        if (args.where.id !== state.booking.id) return null;
        return { ...state.booking };
      },
      findMany: async (args: { where?: Record<string, unknown> } = {}) => {
        const where = args.where ?? {};
        if (where.driverId !== undefined && state.booking.driverId !== where.driverId) return [];
        if (!matches(state.booking.status, where.status)) return [];
        if (!matches(state.booking.paymentStatus, where.paymentStatus)) return [];
        return [{ ...state.booking }];
      },
      updateMany: async (args: { where?: Record<string, unknown>; data?: Record<string, unknown> }) => {
        const where = args.where ?? {};
        if (!matches(state.booking.id, where.id)) return { count: 0 };
        if (where.driverId !== undefined && state.booking.driverId !== where.driverId) return { count: 0 };
        if (!matches(state.booking.status, where.status)) return { count: 0 };
        if (!matches(state.booking.paymentStatus, where.paymentStatus)) return { count: 0 };
        Object.assign(state.booking, args.data ?? {});
        return { count: 1 };
      },
    },
    mpesaTransaction: {
      findFirst: async (args: { where?: Record<string, unknown>; orderBy?: unknown } = {}) => {
        const where = args.where ?? {};
        const hits = state.transactions
          .filter((row) =>
            (where.id === undefined || row.id === where.id) &&
            (where.cityRideBookingId === undefined || row.cityRideBookingId === where.cityRideBookingId) &&
            (where.bookingId === undefined || row.bookingId === where.bookingId) &&
            matches(row.status, where.status))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return hits[0] ? { ...hits[0] } : null;
      },
      findUnique: async (args: { where: { checkoutRequestId?: string; id?: string } }) => {
        const hit = state.transactions.find((row) =>
          (args.where.id === undefined || row.id === args.where.id) &&
          (args.where.checkoutRequestId === undefined || row.checkoutRequestId === args.where.checkoutRequestId));
        return hit ? { ...hit } : null;
      },
      create: async (args: { data: Partial<FakeMpesa> }) => {
        state.counter += 1;
        const row: FakeMpesa = {
          id: `mp-sim-${state.counter}`,
          bookingId: args.data.bookingId ?? null,
          airportTransferId: args.data.airportTransferId ?? null,
          cityRideBookingId: args.data.cityRideBookingId ?? null,
          phone: args.data.phone ?? "",
          amount: args.data.amount ?? 0,
          checkoutRequestId: args.data.checkoutRequestId ?? `ws_CO_SIM_${state.counter}`,
          merchantRequestId: args.data.merchantRequestId ?? `merchant-sim-${state.counter}`,
          mpesaReceipt: args.data.mpesaReceipt ?? null,
          status: args.data.status ?? "pending",
          resultCode: args.data.resultCode ?? null,
          resultDesc: args.data.resultDesc ?? null,
          createdAt: new Date(Date.now() + state.counter),
          confirmedAt: args.data.confirmedAt ?? null,
        };
        state.transactions.push(row);
        return { ...row };
      },
      updateMany: async (args: { where?: Record<string, unknown>; data?: Record<string, unknown> }) => {
        const where = args.where ?? {};
        let count = 0;
        for (const row of state.transactions) {
          if (where.id !== undefined && row.id !== where.id) continue;
          if (where.checkoutRequestId !== undefined && row.checkoutRequestId !== where.checkoutRequestId) continue;
          if (!matches(row.status, where.status)) continue;
          Object.assign(row, args.data ?? {});
          count += 1;
        }
        return { count };
      },
    },
    journalEntry: {
      findUnique: async (args: { where: { sourceKey: string } }) => {
        const hit = state.journals.find((row) => row.sourceKey === args.where.sourceKey);
        return hit ? { id: hit.id, reference: hit.reference } : null;
      },
      create: async (args: { data: Record<string, unknown> }) => {
        state.counter += 1;
        const postings = ((args.data.postings as { create?: FakeJournal["postings"] })?.create ?? []);
        const journal: FakeJournal = {
          id: `journal-sim-${state.counter}`,
          reference: `JRN-SIM-${state.counter}`,
          sourceKey: args.data.sourceKey as string,
          kind: args.data.kind as string,
          cityRideBookingId: (args.data.cityRideBookingId as string | null) ?? null,
          postings,
        };
        state.journals.push(journal);
        return { id: journal.id, reference: journal.reference };
      },
    },
    driver: {
      findUniqueOrThrow: async () => ({ ...state.driver }),
    },
    driverWallet: {
      upsert: async (args: {
        where: { driverId: string };
        create?: { availableMinor?: number };
        update?: { availableMinor?: { increment?: number }; version?: { increment?: number } };
      }) => {
        if (!state.wallet || state.wallet.driverId !== args.where.driverId) {
          state.wallet = {
            driverId: args.where.driverId,
            availableMinor: args.create?.availableMinor ?? 0,
            reservedMinor: 0,
            version: 0,
          };
        } else if (args.update?.availableMinor?.increment) {
          state.wallet.availableMinor += args.update.availableMinor.increment;
          state.wallet.version += args.update?.version?.increment ?? 0;
        }
        return { ...state.wallet };
      },
    },
  };
  Object.assign(db, tx);
  (db as { $transaction: unknown }).$transaction = async (work: (client: typeof tx) => unknown) => work(tx);

  const addTransaction = (overrides: Partial<FakeMpesa> = {}) => {
    state.counter += 1;
    const row: FakeMpesa = {
      id: `mp-sim-${state.counter}`,
      bookingId: null,
      airportTransferId: null,
      cityRideBookingId: state.booking.id,
      phone: "254712345678",
      amount: state.booking.totalMinor,
      checkoutRequestId: `ws_CO_SIM_${state.counter}`,
      merchantRequestId: `merchant-sim-${state.counter}`,
      mpesaReceipt: null,
      status: "stk_push_sent",
      resultCode: null,
      resultDesc: null,
      createdAt: new Date("2026-12-29T10:00:00+03:00"),
      confirmedAt: null,
      ...overrides,
    };
    state.transactions.push(row);
    return row;
  };

  return {
    db,
    state,
    addTransaction,
    reset(overrides = {}) {
      state.booking = makeBooking(overrides.booking);
      state.transactions = (overrides.transactions ?? []).map((row, index) => ({
        id: `mp-seed-${index + 1}`,
        bookingId: null,
        airportTransferId: null,
        cityRideBookingId: state.booking.id,
        phone: "254712345678",
        amount: state.booking.totalMinor,
        checkoutRequestId: `ws_CO_SEED_${index + 1}`,
        merchantRequestId: `merchant-seed-${index + 1}`,
        mpesaReceipt: null,
        status: "stk_push_sent",
        resultCode: null,
        resultDesc: null,
        createdAt: new Date("2026-12-29T10:00:00+03:00"),
        confirmedAt: null,
        ...row,
      }));
      state.journals = [];
      state.wallet = null;
      state.driver = {
        id: "driver-sim",
        status: "active",
        rideService: "all",
        application: { status: "approved", policyVersion: "", documents: [] },
        ...overrides.driver,
      };
      state.counter = 0;
    },
  };
}
