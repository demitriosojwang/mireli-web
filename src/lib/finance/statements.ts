/**
 * Driver earnings analytics, statements and verifiable receipts.
 *
 * Everything here is computed from the ledger and the earnings allocations:
 * a statement is a projection of recorded money, never an editable document.
 * Each statement and receipt carries an HMAC signature so support can verify
 * that the figures it was shown are the ones Mireli recorded.
 */
import { createHmac, createHash } from "node:crypto";
import { db } from "@/lib/db";
import { DriverError } from "@/lib/driver/errors";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import { driverAccountBalance } from "./ledger";
import { formatMinor, nairobiMonthRange } from "./money";
import { driverWallet, maskPhone } from "./shared";
import { withdrawalDto } from "./withdrawals";

const DAY = 86_400_000;

function signingKey(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32) return secret;
  if (isLocalDemoEnabled()) return "mireli-local-preview-only-not-a-production-key";
  // Statements are still served (signature null) rather than failing a read.
  return "";
}

export function signDocument(payload: string): string | null {
  const key = signingKey();
  if (!key) return null;
  return createHmac("sha256", key).update(`mireli-finance:${payload}`).digest("hex");
}

function nairobiDay(date: Date): string {
  return date.toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
}

function dayStart(daysAgo = 0, now = new Date()): Date {
  const date = nairobiDay(new Date(now.getTime() - daysAgo * DAY));
  return new Date(`${date}T00:00:00+03:00`);
}

function monthStart(now = new Date()): Date {
  return nairobiMonthRange(nairobiDay(now).slice(0, 7)).start;
}

function parseDate(value: string | null, name: string): Date | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DriverError(400, "INVALID_DATE", `${name} date is invalid.`);
  const date = new Date(`${value}T00:00:00+03:00`);
  if (!Number.isFinite(date.getTime())) throw new DriverError(400, "INVALID_DATE", `${name} date is invalid.`);
  return date;
}

type Totals = {
  grossMinor: number;
  netMinor: number;
  commissionMinor: number;
  platformFeesMinor: number;
  incentivesMinor: number;
  tipsMinor: number;
  trips: number;
  averageNetMinor: number;
};

const EMPTY_TOTALS: Totals = {
  grossMinor: 0,
  netMinor: 0,
  commissionMinor: 0,
  platformFeesMinor: 0,
  incentivesMinor: 0,
  tipsMinor: 0,
  trips: 0,
  averageNetMinor: 0,
};

async function allocationTotals(driverId: string, from?: Date, to?: Date): Promise<Totals> {
  const aggregate = await db.earningsAllocation.aggregate({
    where: {
      driverId,
      status: "available",
      ...(from || to
        ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } }
        : {}),
    },
    _sum: { fareMinor: true, netMinor: true, commissionMinor: true, platformFeeMinor: true },
    _count: { id: true },
  });
  const netMinor = aggregate._sum.netMinor ?? 0;
  const trips = aggregate._count.id ?? 0;
  return {
    grossMinor: aggregate._sum.fareMinor ?? 0,
    netMinor,
    commissionMinor: aggregate._sum.commissionMinor ?? 0,
    platformFeesMinor: aggregate._sum.platformFeeMinor ?? 0,
    incentivesMinor: 0,
    tipsMinor: 0,
    trips,
    averageNetMinor: trips ? Math.round(netMinor / trips) : 0,
  };
}

/**
 * Earnings overview with period windows, a comparison to the immediately
 * preceding equivalent period (omitted when there is nothing to compare), and
 * a daily/weekly/monthly series for the charts.
 */
export async function walletSummary(driverId: string, url: URL) {
  const periodParam = url.searchParams.get("period") ?? "month";
  const now = new Date();
  const customFrom = parseDate(url.searchParams.get("from"), "From");
  const customTo = parseDate(url.searchParams.get("to"), "To");
  let from: Date | undefined;
  let to: Date | undefined = customTo ? new Date(customTo.getTime() + DAY) : undefined;
  if (customFrom) from = customFrom;
  else if (periodParam === "today") from = dayStart(0, now);
  else if (periodParam === "yesterday") {
    from = dayStart(1, now);
    to = dayStart(0, now);
  } else if (periodParam === "week") from = dayStart(6, now);
  else if (periodParam === "month") from = monthStart(now);
  else if (periodParam !== "lifetime" && !customFrom) {
    throw new DriverError(400, "INVALID_PERIOD", "Choose today, yesterday, week, month, lifetime or a date range.");
  }
  if (customFrom && customTo && customTo < customFrom) throw new DriverError(400, "INVALID_DATE", "The end date is before the start date.");

  const [totals, today, yesterday, week, month, lifetime] = await Promise.all([
    allocationTotals(driverId, from, to),
    allocationTotals(driverId, dayStart(0, now), now),
    allocationTotals(driverId, dayStart(1, now), dayStart(0, now)),
    allocationTotals(driverId, dayStart(6, now), now),
    allocationTotals(driverId, monthStart(now), now),
    allocationTotals(driverId),
  ]);

  let previous: { netMinor: number; trips: number; changePercent: number | null } | null = null;
  if (from && to) {
    const span = to.getTime() - from.getTime();
    const previousTotals = await allocationTotals(driverId, new Date(from.getTime() - span), from);
    previous = {
      netMinor: previousTotals.netMinor,
      trips: previousTotals.trips,
      // A percentage over an empty or one-trip baseline is noise, not insight.
      changePercent: previousTotals.netMinor > 0 && previousTotals.trips >= 2
        ? Math.round(((totals.netMinor - previousTotals.netMinor) / previousTotals.netMinor) * 1000) / 10
        : null,
    };
  }

  // Charts use a bounded recent window; older history stays in the statement.
  const seriesFrom = dayStart(89, now);
  const allocations = await db.earningsAllocation.findMany({
    where: { driverId, status: "available", createdAt: { gte: seriesFrom } },
    select: { createdAt: true, fareMinor: true, netMinor: true },
    orderBy: { createdAt: "asc" },
    take: 4000,
  });
  const dailyMap = new Map<string, { grossMinor: number; netMinor: number; trips: number }>();
  for (let index = 89; index >= 0; index--) {
    dailyMap.set(nairobiDay(new Date(now.getTime() - index * DAY)), { grossMinor: 0, netMinor: 0, trips: 0 });
  }
  const weeklyMap = new Map<string, { grossMinor: number; netMinor: number; trips: number }>();
  const monthlyMap = new Map<string, { grossMinor: number; netMinor: number; trips: number }>();
  for (const allocation of allocations) {
    const day = nairobiDay(allocation.createdAt);
    const daily = dailyMap.get(day);
    if (daily) {
      daily.grossMinor += allocation.fareMinor;
      daily.netMinor += allocation.netMinor;
      daily.trips += 1;
    }
    const weekStart = nairobiDay(new Date(new Date(`${day}T00:00:00+03:00`).getTime() - ((new Date(`${day}T00:00:00+03:00`).getDay() + 6) % 7) * DAY));
    const weekly = weeklyMap.get(weekStart) ?? { grossMinor: 0, netMinor: 0, trips: 0 };
    weekly.grossMinor += allocation.fareMinor;
    weekly.netMinor += allocation.netMinor;
    weekly.trips += 1;
    weeklyMap.set(weekStart, weekly);
    const monthKey = day.slice(0, 7);
    const monthly = monthlyMap.get(monthKey) ?? { grossMinor: 0, netMinor: 0, trips: 0 };
    monthly.grossMinor += allocation.fareMinor;
    monthly.netMinor += allocation.netMinor;
    monthly.trips += 1;
    monthlyMap.set(monthKey, monthly);
  }

  const wallet = await driverWallet(driverId);
  return {
    currency: "KES" as const,
    unit: "minor" as const,
    period: customFrom ? "custom" : periodParam,
    from: from?.toISOString() ?? null,
    to: (to ?? now).toISOString(),
    totals,
    previous,
    windows: { today, yesterday, week, month, lifetime },
    balance: { availableMinor: wallet.availableMinor, reservedMinor: wallet.reservedMinor },
    chart: {
      daily: [...dailyMap.entries()].map(([date, value]) => ({ date, ...value })),
      weekly: [...weeklyMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, value]) => ({ week, ...value })),
      monthly: [...monthlyMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, value]) => ({ month, ...value })),
    },
    serverTime: now.toISOString(),
  };
}

export type StatementLine = {
  id: string;
  date: string;
  type: "trip_earning" | "withdrawal" | "adjustment" | "reversal";
  reference: string;
  description: string;
  tripId: string | null;
  bookingId: string | null;
  grossMinor: number | null;
  commissionMinor: number | null;
  platformFeeMinor: number | null;
  netMinor: number;
  status: string;
};

/** An authoritative statement for a period, with opening and closing balance. */
export async function walletStatement(driverId: string, url: URL) {
  const defaultFrom = new Date(Date.now() - 30 * DAY);
  const from = parseDate(url.searchParams.get("from"), "From") ?? defaultFrom;
  const toDate = parseDate(url.searchParams.get("to"), "To") ?? new Date();
  const to = new Date(toDate.getTime() + DAY);
  if (to <= from) throw new DriverError(400, "INVALID_DATE", "The end date is before the start date.");

  const driver = await db.driver.findUnique({ where: { id: driverId }, select: { name: true, plate: true } });
  if (!driver) throw new DriverError(404, "NOT_FOUND", "Driver account not found.");
  const [allocations, withdrawals, adjustments, openingMinor, closingMinor] = await Promise.all([
    db.earningsAllocation.findMany({
      where: { driverId, createdAt: { gte: from, lt: to } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true, createdAt: true, tripId: true, bookingId: true, fareMinor: true,
        commissionMinor: true, platformFeeMinor: true, netMinor: true, status: true,
      },
      take: 1000,
    }),
    db.withdrawal.findMany({
      where: { driverId, kind: "driver", status: { in: ["succeeded", "reversed"] }, settledAt: { gte: from, lt: to } },
      orderBy: { settledAt: "asc" },
      select: { id: true, reference: true, amountMinor: true, feeMinor: true, receivedMinor: true, status: true, settledAt: true },
      take: 500,
    }),
    db.ledgerPosting.findMany({
      where: {
        driverId,
        accountId: "driver_available",
        journal: { kind: { in: ["adjustment", "reversal"] }, occurredAt: { gte: from, lt: to } },
      },
      include: { journal: { select: { reference: true, description: true, occurredAt: true, kind: true } } },
      orderBy: { createdAt: "asc" },
      take: 200,
    }),
    driverAccountBalance(db, "driver_available", driverId, from),
    driverAccountBalance(db, "driver_available", driverId, to),
  ]);

  const lines: StatementLine[] = [
    ...allocations.map((allocation) => ({
      id: allocation.id,
      date: allocation.createdAt.toISOString(),
      type: "trip_earning" as const,
      reference: `EARN-${allocation.id.slice(-8).toUpperCase()}`,
      description: "Completed trip earnings",
      tripId: allocation.tripId,
      bookingId: allocation.bookingId,
      grossMinor: allocation.fareMinor,
      commissionMinor: allocation.commissionMinor,
      platformFeeMinor: allocation.platformFeeMinor,
      netMinor: allocation.netMinor,
      status: allocation.status,
    })),
    ...withdrawals.map((withdrawal) => ({
      id: withdrawal.id,
      date: (withdrawal.settledAt ?? new Date()).toISOString(),
      type: "withdrawal" as const,
      reference: withdrawal.reference,
      description: withdrawal.status === "reversed" ? "Withdrawal reversed by provider" : "Withdrawal to M-PESA",
      tripId: null,
      bookingId: null,
      grossMinor: null,
      commissionMinor: null,
      platformFeeMinor: withdrawal.feeMinor,
      netMinor: -withdrawal.amountMinor,
      status: withdrawal.status,
    })),
    ...adjustments.map((posting) => ({
      id: posting.id,
      date: posting.journal.occurredAt.toISOString(),
      type: posting.journal.kind === "reversal" ? ("reversal" as const) : ("adjustment" as const),
      reference: posting.journal.reference,
      description: posting.journal.description,
      tripId: null,
      bookingId: null,
      grossMinor: null,
      commissionMinor: null,
      platformFeeMinor: null,
      netMinor: posting.direction === "credit" ? posting.amountMinor : -posting.amountMinor,
      status: "completed",
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const grossTripMinor = allocations.reduce((sum, allocation) => sum + allocation.fareMinor, 0);
  const commissionMinor = allocations.reduce((sum, allocation) => sum + allocation.commissionMinor, 0);
  const platformFeesMinor = allocations.reduce((sum, allocation) => sum + allocation.platformFeeMinor, 0);
  const withdrawnMinor = withdrawals.reduce((sum, withdrawal) => sum + withdrawal.amountMinor, 0);
  const adjustmentsMinor = adjustments.reduce(
    (sum, posting) => sum + (posting.direction === "credit" ? posting.amountMinor : -posting.amountMinor),
    0,
  );
  const totals = {
    grossTripMinor,
    commissionMinor,
    platformFeesMinor,
    incentivesMinor: 0,
    tipsMinor: 0,
    otherDeductionsMinor: 0,
    withdrawnMinor,
    adjustmentsMinor,
    netCreditedMinor: grossTripMinor - commissionMinor - platformFeesMinor + adjustmentsMinor,
    trips: allocations.length,
  };
  const signaturePayload = JSON.stringify({
    driverId,
    from: nairobiDay(from),
    to: nairobiDay(toDate),
    openingMinor,
    closingMinor,
    totals,
    lines: lines.length,
  });
  const statementReference = `ST-${createHash("sha256").update(signaturePayload).digest("hex").slice(0, 12).toUpperCase()}`;
  return {
    currency: "KES" as const,
    unit: "minor" as const,
    driver: { name: driver.name, plate: driver.plate },
    period: { from: nairobiDay(from), to: nairobiDay(toDate) },
    openingMinor,
    closingMinor,
    totals,
    lines,
    statementReference,
    generatedAt: new Date().toISOString(),
    signature: signDocument(signaturePayload),
    note: "Generated from Mireli's financial ledger. Pending earnings are not part of this statement.",
  };
}

/** A statement of account summary in plain text, for download/sharing. */
export async function statementCsv(driverId: string, url: URL): Promise<{ filename: string; body: string }> {
  const statement = await walletStatement(driverId, url);
  const rows = [
    ["Mireli Driver statement", statement.statementReference],
    ["Driver", statement.driver.name],
    ["Period", `${statement.period.from} to ${statement.period.to}`],
    ["Opening balance (KES)", (statement.openingMinor / 100).toFixed(2)],
    [],
    ["Date", "Type", "Reference", "Description", "Gross", "Commission", "Platform fee", "Net", "Status"],
    ...statement.lines.map((line) => [
      line.date.slice(0, 10),
      line.type,
      line.reference,
      line.description.replace(/[",\n]/g, " "),
      line.grossMinor == null ? "" : (line.grossMinor / 100).toFixed(2),
      line.commissionMinor == null ? "" : (line.commissionMinor / 100).toFixed(2),
      line.platformFeeMinor == null ? "" : (line.platformFeeMinor / 100).toFixed(2),
      (line.netMinor / 100).toFixed(2),
      line.status,
    ]),
    [],
    ["Closing balance (KES)", (statement.closingMinor / 100).toFixed(2)],
    ["Generated", statement.generatedAt],
  ];
  const body = rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  return { filename: `mireli-statement-${statement.period.from}-${statement.period.to}.csv`, body };
}

/** A single verifiable withdrawal receipt, owned by the requesting driver. */
export async function withdrawalReceipt(driverId: string, withdrawalId: string) {
  const withdrawal = await db.withdrawal.findFirst({
    where: { id: withdrawalId, driverId },
    include: { attempts: { orderBy: { createdAt: "desc" } } },
  });
  if (!withdrawal) throw new DriverError(404, "NOT_FOUND", "Withdrawal not found.");
  if (withdrawal.status !== "succeeded") {
    throw new DriverError(409, "RECEIPT_NOT_READY", "A receipt is available only after the M-PESA transfer is confirmed.");
  }
  const driver = await db.driver.findUnique({ where: { id: driverId }, select: { name: true, plate: true } });
  const dto = await withdrawalDto(withdrawal, withdrawal.attempts[0]);
  const payload = JSON.stringify({
    withdrawalId: withdrawal.id,
    reference: withdrawal.reference,
    amountMinor: withdrawal.amountMinor,
    feeMinor: withdrawal.feeMinor,
    receivedMinor: withdrawal.receivedMinor,
    receipt: dto.receipt,
    settledAt: withdrawal.settledAt?.toISOString() ?? null,
  });
  return {
    currency: "KES" as const,
    unit: "minor" as const,
    driver: { name: driver?.name ?? "Mireli driver", plate: driver?.plate ?? null },
    reference: withdrawal.reference,
    amountMinor: withdrawal.amountMinor,
    feeMinor: withdrawal.feeMinor,
    receivedMinor: withdrawal.receivedMinor,
    destinationMasked: maskPhone(withdrawal.destinationPhone),
    mpesaReceipt: dto.receipt,
    status: withdrawal.status,
    settledAt: withdrawal.settledAt?.toISOString() ?? null,
    generatedAt: new Date().toISOString(),
    signature: signDocument(payload),
    note: "Official Mireli withdrawal receipt. Amounts are fixed by the financial ledger.",
  };
}

/** Recompute a receipt signature so support can verify a screenshot or PDF. */
export async function verifyWithdrawalReceipt(reference: string, signature: string) {
  const withdrawal = await db.withdrawal.findUnique({
    where: { reference },
    include: { attempts: { orderBy: { createdAt: "desc" } } },
  });
  if (!withdrawal || withdrawal.status !== "succeeded") return { valid: false };
  const attempt = withdrawal.attempts[0];
  const payload = JSON.stringify({
    withdrawalId: withdrawal.id,
    reference: withdrawal.reference,
    amountMinor: withdrawal.amountMinor,
    feeMinor: withdrawal.feeMinor,
    receivedMinor: withdrawal.receivedMinor,
    receipt: attempt?.receipt ?? null,
    settledAt: withdrawal.settledAt?.toISOString() ?? null,
  });
  const expected = signDocument(payload);
  return {
    valid: !!expected && expected === signature,
    reference: withdrawal.reference,
    amountMinor: withdrawal.amountMinor,
    settledAt: withdrawal.settledAt?.toISOString() ?? null,
    receipt: attempt?.receipt ?? null,
  };
}

export { formatMinor };
