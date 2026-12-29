/**
 * The immutable double-entry ledger.
 *
 * Rules enforced here, not by convention:
 *  - every journal has at least two postings and debits equal credits;
 *  - `sourceKey` makes the journal idempotent, so a retried payment callback
 *    or a crash between steps can never post the same money twice;
 *  - nothing is ever updated or deleted. A correction is a compensating
 *    journal, which is why the ledger (not a mutable balance column) is the
 *    accounting authority.
 */
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { DriverError } from "@/lib/driver/errors";
import { assertMinor } from "./money";

export const ACCOUNT_CODES = [
  "passenger_collections",
  "payout_clearing",
  "unsettled_fare_liability",
  "driver_available",
  "driver_reserved",
  "refund_liability",
  "vat_payable",
  "mireli_commission_revenue",
  "mireli_platform_fees_revenue",
  "mireli_payout_fees_revenue",
  "mireli_operating_funds",
  "company_reserves",
  "founder_distributions_payable",
  "tax_provision",
  "operating_expense",
  "payment_charges_expense",
  "promotional_fare_expense",
] as const;

export type AccountCode = (typeof ACCOUNT_CODES)[number];

/** The normal side of each account. Assets/expenses are debit-normal; the
 *  rest are credit-normal. `balanceMinor` reports the normal-side balance. */
export const ACCOUNT_TYPE: Record<AccountCode, "asset" | "liability" | "revenue" | "expense" | "equity"> = {
  passenger_collections: "asset",
  payout_clearing: "asset",
  unsettled_fare_liability: "liability",
  driver_available: "liability",
  driver_reserved: "liability",
  refund_liability: "liability",
  vat_payable: "liability",
  mireli_commission_revenue: "revenue",
  mireli_platform_fees_revenue: "revenue",
  mireli_payout_fees_revenue: "revenue",
  mireli_operating_funds: "equity",
  company_reserves: "equity",
  founder_distributions_payable: "equity",
  tax_provision: "liability",
  operating_expense: "expense",
  payment_charges_expense: "expense",
  promotional_fare_expense: "expense",
};

export type Posting = {
  account: AccountCode;
  direction: "debit" | "credit";
  amountMinor: number;
  driverId?: string | null;
};

export type JournalKind =
  | "collection"
  | "earnings"
  | "refund"
  | "withdrawal"
  | "withdrawal_settlement"
  | "disbursement"
  | "expense"
  | "settlement"
  | "distribution"
  | "reversal"
  | "adjustment"
  | "credit";

export type JournalParams = {
  sourceKey: string;
  kind: JournalKind;
  description: string;
  actorId: string;
  actorRole: "passenger" | "admin" | "system" | "driver" | "compliance" | "finance";
  occurredAt?: Date;
  bookingId?: string | null;
  cityRideBookingId?: string | null;
  airportTransferId?: string | null;
  tripId?: string | null;
  withdrawalId?: string | null;
  founderDistributionId?: string | null;
  settlementId?: string | null;
  reversalOfId?: string | null;
  postings: Posting[];
};

export type JournalRef = { id: string; reference: string; duplicate: boolean };

type Client = Prisma.TransactionClient;

/** Pure validation so tests can exercise the invariant without a database. */
export function validatePostings(postings: Posting[]): void {
  if (postings.length < 2) throw new DriverError(409, "INVALID_JOURNAL", "A journal needs at least two postings.");
  let debits = 0;
  let credits = 0;
  for (const posting of postings) {
    if (!ACCOUNT_CODES.includes(posting.account)) throw new DriverError(409, "INVALID_JOURNAL", "Unknown ledger account.");
    if (posting.direction !== "debit" && posting.direction !== "credit") throw new DriverError(409, "INVALID_JOURNAL", "Unknown posting direction.");
    assertMinor(posting.amountMinor, "Posting amount", 0);
    if (posting.amountMinor === 0) throw new DriverError(409, "INVALID_JOURNAL", "A posting cannot be zero.");
    if (posting.direction === "debit") debits += posting.amountMinor;
    else credits += posting.amountMinor;
    if (!Number.isSafeInteger(debits) || !Number.isSafeInteger(credits)) throw new DriverError(409, "INVALID_JOURNAL", "Journal total is too large.");
  }
  if (debits !== credits) throw new DriverError(409, "UNBALANCED_JOURNAL", "Every journal must balance.");
}

function newReference(occurredAt: Date): string {
  return `JRN-${occurredAt.getUTCFullYear()}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

/** Post one journal. Safe to call twice with the same sourceKey: the second
 *  call returns the original journal instead of moving money again. */
export async function postJournal(tx: Client, params: JournalParams): Promise<JournalRef> {
  validatePostings(params.postings);
  const existing = await tx.journalEntry.findUnique({
    where: { sourceKey: params.sourceKey },
    select: { id: true, reference: true },
  });
  if (existing) return { ...existing, duplicate: true };

  const occurredAt = params.occurredAt ?? new Date();
  try {
    const created = await tx.journalEntry.create({
      data: {
        reference: newReference(occurredAt),
        sourceKey: params.sourceKey,
        kind: params.kind,
        description: params.description,
        occurredAt,
        actorId: params.actorId,
        actorRole: params.actorRole,
        bookingId: params.bookingId ?? null,
        cityRideBookingId: params.cityRideBookingId ?? null,
        airportTransferId: params.airportTransferId ?? null,
        tripId: params.tripId ?? null,
        withdrawalId: params.withdrawalId ?? null,
        founderDistributionId: params.founderDistributionId ?? null,
        settlementId: params.settlementId ?? null,
        reversalOfId: params.reversalOfId ?? null,
        postings: {
          create: params.postings.map((posting) => ({
            accountId: posting.account,
            driverId: posting.driverId ?? null,
            direction: posting.direction,
            amountMinor: posting.amountMinor,
          })),
        },
      },
      select: { id: true, reference: true },
    });
    return { ...created, duplicate: false };
  } catch (error) {
    // A concurrent duplicate hit the unique sourceKey. The money has already
    // moved in the winning transaction; return that journal.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await tx.journalEntry.findUnique({
        where: { sourceKey: params.sourceKey },
        select: { id: true, reference: true },
      });
      if (raced) return { ...raced, duplicate: true };
    }
    throw error;
  }
}

export type AccountTotals = Record<string, { debitMinor: number; creditMinor: number; netMinor: number }>;

/** Aggregated postings. `netMinor` is always credits minus debits. */
export async function accountTotals(
  tx: Client,
  filter: { from?: Date; to?: Date; accountId?: AccountCode; driverId?: string; kind?: JournalKind } = {},
): Promise<AccountTotals> {
  const rows = await tx.ledgerPosting.groupBy({
    by: ["accountId", "direction"],
    where: {
      ...(filter.accountId ? { accountId: filter.accountId } : {}),
      ...(filter.driverId ? { driverId: filter.driverId } : {}),
      ...(filter.from || filter.to || filter.kind
        ? {
            journal: {
              ...(filter.kind ? { kind: filter.kind } : {}),
              ...(filter.from || filter.to
                ? { occurredAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lt: filter.to } : {}) } }
                : {}),
            },
          }
        : {}),
    },
    _sum: { amountMinor: true },
  });
  const totals: AccountTotals = {};
  for (const code of ACCOUNT_CODES) totals[code] = { debitMinor: 0, creditMinor: 0, netMinor: 0 };
  for (const row of rows) {
    const entry = totals[row.accountId] ?? { debitMinor: 0, creditMinor: 0, netMinor: 0 };
    const amount = row._sum.amountMinor ?? 0;
    if (row.direction === "debit") entry.debitMinor += amount;
    else entry.creditMinor += amount;
    entry.netMinor = entry.creditMinor - entry.debitMinor;
    totals[row.accountId] = entry;
  }
  return totals;
}

/** Balance on the account's normal side. */
export function normalBalance(code: AccountCode, totals: AccountTotals): number {
  const entry = totals[code] ?? { debitMinor: 0, creditMinor: 0, netMinor: 0 };
  return ACCOUNT_TYPE[code] === "asset" || ACCOUNT_TYPE[code] === "expense"
    ? entry.debitMinor - entry.creditMinor
    : entry.creditMinor - entry.debitMinor;
}

/** Net credit-debit on an account for one driver (driver sub-ledger). */
export async function driverAccountBalance(
  tx: Client,
  account: "driver_available" | "driver_reserved",
  driverId: string,
  upto?: Date,
): Promise<number> {
  const rows = await tx.ledgerPosting.groupBy({
    by: ["direction"],
    where: { accountId: account, driverId, ...(upto ? { journal: { occurredAt: { lt: upto } } } : {}) },
    _sum: { amountMinor: true },
  });
  let balance = 0;
  for (const row of rows) {
    const amount = row._sum.amountMinor ?? 0;
    balance += row.direction === "credit" ? amount : -amount;
  }
  return balance;
}

/** Money the platform owes drivers: withdrawable plus reserved. */
export async function driverLiabilities(tx: Client): Promise<{ availableMinor: number; reservedMinor: number; totalMinor: number }> {
  const totals = await accountTotals(tx);
  const availableMinor = normalBalance("driver_available", totals);
  const reservedMinor = normalBalance("driver_reserved", totals);
  return { availableMinor, reservedMinor, totalMinor: availableMinor + reservedMinor };
}

/** Global proof that the journal is consistent: every debit has a credit. */
export async function ledgerIntegrity(tx: Client): Promise<{
  debitMinor: number;
  creditMinor: number;
  balanced: boolean;
  unbalancedJournals: { id: string; reference: string }[];
}> {
  const totals = await accountTotals(tx);
  const debitMinor = Object.values(totals).reduce((sum, entry) => sum + entry.debitMinor, 0);
  const creditMinor = Object.values(totals).reduce((sum, entry) => sum + entry.creditMinor, 0);
  const unbalanced = await tx.$queryRaw<{ id: string; reference: string }[]>`
    SELECT j."id", j."reference"
    FROM "JournalEntry" j
    JOIN "LedgerPosting" p ON p."journalId" = j."id"
    GROUP BY j."id", j."reference"
    HAVING SUM(CASE WHEN p."direction" = 'debit' THEN p."amountMinor" ELSE -p."amountMinor" END) <> 0
    LIMIT 50
  `;
  return { debitMinor, creditMinor, balanced: debitMinor === creditMinor && unbalanced.length === 0, unbalancedJournals: unbalanced };
}

/** Convenience for callers that already hold `db` rather than a transaction. */
export const ledgerDb = db;
