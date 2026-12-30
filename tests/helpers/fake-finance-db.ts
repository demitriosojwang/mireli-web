/**
 * Purpose-built in-memory stand-in for the Prisma client, covering exactly the
 * queries the withdrawal engine makes. Tests use it to exercise the real
 * engine end to end (reservation, journals, callbacks) without a database.
 */
type Row = Record<string, any>;

export type FinanceDb = ReturnType<typeof createFinanceDb>;

export function createFinanceDb() {
  const empty = () => ({
    wallets: new Map<string, Row>(),
    withdrawals: [] as Row[],
    attempts: [] as Row[],
    journals: new Map<string, Row>(),
    audits: [] as Row[],
    config: null as Row | null,
    driver: null as Row | null,
    founderDistributions: [] as Row[],
    beneficiaries: new Map<string, Row>(),
    seq: 0,
  });
  let state = empty();

  const attemptFor = (withdrawalId: string) =>
    [...state.attempts].filter((row) => row.withdrawalId === withdrawalId).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;

  const matchWithdrawal = (row: Row, where: Row = {}) => {
    if (where.id && row.id !== where.id) return false;
    if (where.driverId && row.driverId !== where.driverId) return false;
    if (where.status) {
      if (where.status.in) return where.status.in.includes(row.status);
      if (where.status.notIn) return !where.status.notIn.includes(row.status);
      if (row.status !== where.status) return false;
    }
    if (where.requestedAt?.gte && row.requestedAt < where.requestedAt.gte) return false;
    return true;
  };

  const api: Row = {
    driverWallet: {
      upsert: async ({ where, create }: Row) => {
        if (!state.wallets.has(where.driverId)) {
          state.wallets.set(where.driverId, {
            driverId: where.driverId,
            availableMinor: create?.availableMinor ?? 0,
            reservedMinor: create?.reservedMinor ?? 0,
            version: 0,
          });
        }
        return { ...state.wallets.get(where.driverId)! };
      },
      findUnique: async ({ where }: Row) => {
        const row = state.wallets.get(where.driverId);
        return row ? { ...row } : null;
      },
      findUniqueOrThrow: async ({ where }: Row) => {
        const row = state.wallets.get(where.driverId);
        if (!row) throw new Error("wallet missing");
        return { ...row };
      },
      create: async ({ data }: Row) => {
        state.wallets.set(data.driverId, { reservedMinor: 0, version: 0, ...data });
        return { ...state.wallets.get(data.driverId)! };
      },
      update: async ({ where, data }: Row) => {
        const row = state.wallets.get(where.driverId);
        if (!row) throw new Error("wallet missing");
        Object.assign(row, data);
        if (data.version?.increment) row.version += data.version.increment;
        return { ...row };
      },
    },
    driver: {
      findUnique: async ({ where, select }: Row) => {
        if (!state.driver || state.driver.id !== where.id) return null;
        if (!select) return { ...state.driver };
        return {
          mpesaNumber: state.driver.mpesaNumber,
          status: state.driver.status,
          payoutDestination: state.driver.payoutDestination ?? null,
        };
      },
    },
    platformConfig: { findUnique: async () => (state.config ? { ...state.config } : null) },
    withdrawal: {
      create: async ({ data }: Row) => {
        state.seq += 1;
        const row: Row = {
          id: `wd-${state.seq}`,
          reference: `WD-TEST${state.seq}`,
          requestedAt: new Date(),
          reservedAt: null,
          submittedAt: null,
          settledAt: null,
          reversedAt: null,
          failureReason: null,
          reviewNote: null,
          attempts: [],
          ...data,
        };
        state.withdrawals.push(row);
        return { ...row };
      },
      findUnique: async ({ where }: Row) => {
        if (where.id) return state.withdrawals.find((row) => row.id === where.id) ?? null;
        const key = where.driverId_idempotencyKey;
        if (key) {
          return state.withdrawals.find((row) => row.driverId === key.driverId && row.idempotencyKey === key.idempotencyKey) ?? null;
        }
        return null;
      },
      findUniqueOrThrow: async ({ where }: Row) => {
        const row = state.withdrawals.find((item) => item.id === where.id);
        if (!row) throw new Error("withdrawal missing");
        return { ...row };
      },
      findFirst: async ({ where }: Row) => {
        const row = state.withdrawals.find((item) => matchWithdrawal(item, where));
        return row ? { ...row } : null;
      },
      findMany: async (args: Row = {}) => {
        let rows = state.withdrawals.filter((row) => matchWithdrawal(row, args.where)).sort(
          (a, b) => b.requestedAt.getTime() - a.requestedAt.getTime() || String(b.id).localeCompare(String(a.id)),
        );
        if (args.cursor?.id) {
          const index = rows.findIndex((row) => row.id === args.cursor.id);
          rows = index >= 0 ? rows.slice(index + (args.skip ?? 1)) : [];
        }
        const selected = typeof args.take === "number" ? rows.slice(0, args.take) : rows;
        return selected.map((row) => ({
          ...row,
          ...(args.include?.attempts ? { attempts: [attemptFor(row.id)].filter(Boolean) } : {}),
          ...(args.include?.driver ? { driver: null } : {}),
        }));
      },
      updateMany: async ({ where, data }: Row) => {
        const rows = state.withdrawals.filter((row) => matchWithdrawal(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: Row) => {
        const row = state.withdrawals.find((item) => item.id === where.id);
        if (!row) throw new Error("withdrawal missing");
        Object.assign(row, data);
        return { ...row };
      },
    },
    withdrawalAttempt: {
      create: async ({ data }: Row) => {
        state.seq += 1;
        const row: Row = {
          id: `att-${state.seq}`,
          createdAt: new Date(),
          state: "submitted",
          receipt: null,
          conversationId: null,
          resultCode: null,
          ...data,
        };
        state.attempts.push(row);
        return { ...row };
      },
      findUnique: async ({ where, include }: Row) => {
        const row = where.id
          ? state.attempts.find((item) => item.id === where.id)
          : state.attempts.find((item) => item.callbackHash === where.callbackHash);
        if (!row) return null;
        return include?.withdrawal
          ? { ...row, withdrawal: { ...state.withdrawals.find((item) => item.id === row.withdrawalId)! } }
          : { ...row };
      },
      findFirst: async ({ where }: Row) =>
        state.attempts.filter((row) => !where?.withdrawalId || row.withdrawalId === where.withdrawalId).sort(
          (a, b) => b.createdAt - a.createdAt,
        )[0] ?? null,
      count: async ({ where }: Row) =>
        state.attempts.filter((row) => row.withdrawalId === where.withdrawalId && where.state.in.includes(row.state)).length,
      updateMany: async ({ where, data }: Row) => {
        const rows = state.attempts.filter(
          (row) =>
            (!where.id || row.id === where.id) &&
            (!where.withdrawalId || row.withdrawalId === where.withdrawalId) &&
            (!where.state?.in || where.state.in.includes(row.state)),
        );
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: Row) => {
        const row = state.attempts.find((item) => item.id === where.id);
        if (!row) throw new Error("attempt missing");
        Object.assign(row, data);
        return { ...row };
      },
    },
    journalEntry: {
      findUnique: async ({ where }: Row) => state.journals.get(where.sourceKey) ?? null,
      create: async ({ data }: Row) => {
        state.seq += 1;
        const record = {
          id: `journal-${state.seq}`,
          reference: `JRN-TEST-${state.seq}`,
          sourceKey: data.sourceKey,
          kind: data.kind,
          postings: data.postings?.create ?? [],
        };
        state.journals.set(data.sourceKey, record);
        return { id: record.id, reference: record.reference };
      },
    },
    auditLog: { create: async ({ data }: Row) => { state.audits.push(data); return { ...data, id: `audit-${state.audits.length}` }; } },
    founderBeneficiary: {
      findUnique: async ({ where }: Row) => {
        const row = state.beneficiaries.get(where.founderKey);
        return row ? { ...row } : null;
      },
    },
    founderDistribution: {
      findUnique: async ({ where }: Row) => {
        const row = state.founderDistributions.find((item) => item.id === where.id);
        return row ? { ...row } : null;
      },
      updateMany: async ({ where, data }: Row) => {
        const rows = state.founderDistributions.filter((row) =>
          (!where.id || row.id === where.id) &&
          (!where.status || row.status === where.status) &&
          (where.withdrawalId === undefined || row.withdrawalId === where.withdrawalId),
        );
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
      update: async ({ where, data }: Row) => {
        const row = state.founderDistributions.find((item) => item.id === where.id);
        if (!row) throw new Error("founder distribution missing");
        Object.assign(row, data);
        return { ...row };
      },
    },
    settlement: { findUnique: async () => null, findMany: async () => [] },
    refundRecord: { aggregate: async () => ({ _sum: { amount: 0 } }) },
    $queryRaw: async () => [],
    $transaction: async (work: (tx: Row) => unknown) => work(api),
  };

  return {
    ...api,
    __reset(seed: {
      availableMinor?: number;
      reservedMinor?: number;
      config?: Row;
      driver?: Row;
      founderDistribution?: Row;
      beneficiary?: Row;
    } = {}) {
      state = empty();
      state.config = {
        id: "main",
        driverWalletEnabled: true,
        payoutsPaused: false,
        withdrawalMinMinor: 10_000,
        withdrawalMaxMinor: 5_000_000,
        withdrawalFeeMinor: 0,
        withdrawalDailyLimitMinor: 10_000_000,
        withdrawalDailyCount: 3,
        ...(seed.config ?? {}),
      };
      state.driver = {
        id: "driver-1",
        mpesaNumber: "254712345678",
        status: "active",
        payoutDestination: { id: "dest-1", phone: "254712345678", status: "approved", version: 1 },
        ...(seed.driver ?? {}),
      };
      state.wallets.set("driver-1", {
        driverId: "driver-1",
        availableMinor: seed.availableMinor ?? 500_000,
        reservedMinor: seed.reservedMinor ?? 0,
        version: 1,
      });
      if (seed.founderDistribution) state.founderDistributions.push({ ...seed.founderDistribution });
      if (seed.beneficiary) state.beneficiaries.set(seed.beneficiary.founderKey, { ...seed.beneficiary });
    },
    __wallet(driverId = "driver-1") {
      return { ...state.wallets.get(driverId)! };
    },
    __withdrawals() {
      return state.withdrawals.map((row) => ({ ...row }));
    },
    __attempts() {
      return state.attempts.map((row) => ({ ...row }));
    },
    __journals() {
      return [...state.journals.values()];
    },
    __audits() {
      return [...state.audits];
    },
    __founderDistributions() {
      return state.founderDistributions.map((row) => ({ ...row }));
    },
  };
}
