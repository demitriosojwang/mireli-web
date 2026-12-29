/**
 * Administrator financial reporting and reconciliation.
 *
 * The overview answers "what money does Mireli hold, and who does it belong
 * to?" Reconciliation compares the materialized wallet rows against the ledger
 * and surfaces anything the automatic flows could not settle.
 */
import { db } from "@/lib/db";
import { ACCOUNT_CODES, accountTotals, driverLiabilities, ledgerIntegrity, normalBalance } from "./ledger";
import { previousNairobiPeriod } from "./money";
import { settlementFigures } from "./settlement";

export async function financeOverview() {
  const now = new Date();
  const [totals, liabilities, integrity, withdrawalGroups, unknown, settlements, wallets, pendingSettlements] = await Promise.all([
    accountTotals(db),
    driverLiabilities(db),
    ledgerIntegrity(db),
    db.withdrawal.groupBy({
      by: ["status"],
      where: { kind: "driver" },
      _sum: { amountMinor: true, feeMinor: true },
      _count: { id: true },
    }),
    db.withdrawal.findMany({
      where: { status: { in: ["unknown", "review_required", "processing"] } },
      orderBy: { requestedAt: "asc" },
      take: 50,
      select: {
        id: true, reference: true, kind: true, status: true, amountMinor: true,
        requestedAt: true, failureReason: true, driver: { select: { name: true, plate: true } },
      },
    }),
    db.settlement.findMany({ orderBy: { period: "desc" }, take: 6, include: { distributions: true } }),
    db.driverWallet.findMany({ select: { driverId: true, availableMinor: true, reservedMinor: true } }),
    db.withdrawal.count({ where: { kind: "driver", status: { in: ["requested", "reserved", "submitted", "processing"] } } }),
  ]);

  const period = previousNairobiPeriod(now);
  let periodFigures: Awaited<ReturnType<typeof settlementFigures>> | null = null;
  try {
    periodFigures = await settlementFigures(period);
  } catch {
    periodFigures = null;
  }

  const byStatus: Record<string, { count: number; amountMinor: number }> = {};
  for (const group of withdrawalGroups) {
    byStatus[group.status] = { count: group._count.id, amountMinor: group._sum.amountMinor ?? 0 };
  }

  const collectionsMinor = normalBalance("passenger_collections", totals);
  const clearingMinor = normalBalance("payout_clearing", totals);
  const unsettledMinor = normalBalance("unsettled_fare_liability", totals);
  const founderPayableMinor = normalBalance("founder_distributions_payable", totals);
  const commissionRevenueMinor = normalBalance("mireli_commission_revenue", totals);
  const feeRevenueMinor =
    normalBalance("mireli_platform_fees_revenue", totals) + normalBalance("mireli_payout_fees_revenue", totals);
  const operatingExpensesMinor = normalBalance("operating_expense", totals);
  const paymentChargesMinor = normalBalance("payment_charges_expense", totals);
  const taxProvisionsMinor = normalBalance("tax_provision", totals);
  const reservesMinor = normalBalance("company_reserves", totals);
  const restrictedMinor = liabilities.totalMinor + unsettledMinor + founderPayableMinor + clearingMinor + taxProvisionsMinor;
  const freeCompanyCashMinor = collectionsMinor - restrictedMinor;
  const walletAvailable = wallets.reduce((sum, wallet) => sum + wallet.availableMinor, 0);
  const walletReserved = wallets.reduce((sum, wallet) => sum + wallet.reservedMinor, 0);

  return {
    currency: "KES",
    unit: "minor",
    generatedAt: now.toISOString(),
    accounts: Object.fromEntries(
      ACCOUNT_CODES.map((code) => [
        code,
        {
          debitMinor: totals[code]?.debitMinor ?? 0,
          creditMinor: totals[code]?.creditMinor ?? 0,
          balanceMinor: normalBalance(code, totals),
        },
      ]),
    ),
    money: {
      passengerCollectionsMinor: collectionsMinor,
      unsettledFaresMinor: unsettledMinor,
      inTransitMinor: clearingMinor,
      driverAvailableMinor: liabilities.availableMinor,
      driverReservedMinor: liabilities.reservedMinor,
      driverLiabilityMinor: liabilities.totalMinor,
      founderPayableMinor,
      commissionRevenueMinor,
      feeRevenueMinor,
      operatingExpensesMinor,
      paymentChargesMinor,
      taxProvisionsMinor,
      reservesMinor,
      distributableMinor: Math.max(0, commissionRevenueMinor + feeRevenueMinor - operatingExpensesMinor - paymentChargesMinor - taxProvisionsMinor - reservesMinor),
      restrictedMinor,
      freeCompanyCashMinor,
      liquidityCoverageRatio: liabilities.totalMinor > 0
        ? Math.round((collectionsMinor / liabilities.totalMinor) * 100) / 100
        : null,
    },
    payouts: {
      byStatus,
      openCount: pendingSettlements,
      unresolved: unknown.map((withdrawal) => ({
        id: withdrawal.id,
        reference: withdrawal.reference,
        kind: withdrawal.kind,
        status: withdrawal.status,
        amountMinor: withdrawal.amountMinor,
        requestedAt: withdrawal.requestedAt.toISOString(),
        failureReason: withdrawal.failureReason,
        driver: withdrawal.driver?.name ?? null,
        plate: withdrawal.driver?.plate ?? null,
      })),
    },
    settlements: settlements.map((settlement) => ({
      id: settlement.id,
      period: settlement.period,
      status: settlement.status,
      distributableMinor: settlement.distributableMinor,
      companyCashMinor: settlement.companyCashMinor,
      providerFundsVerified: settlement.providerFundsVerified,
      distributions: settlement.distributions.length,
    })),
    period: periodFigures ? { period, ...periodFigures } : { period },
    reconciliation: {
      ledgerBalanced: integrity.balanced,
      debitMinor: integrity.debitMinor,
      creditMinor: integrity.creditMinor,
      unbalancedJournals: integrity.unbalancedJournals,
      walletDriftMinor: walletAvailable - liabilities.availableMinor,
      walletReservedDriftMinor: walletReserved - liabilities.reservedMinor,
    },
  };
}

/** Per-driver wallet drift, unposted legacy collections, and stuck payouts. */
export async function financeReconciliation() {
  const [postings, wallets, legacyEntries, withdrawals, integrity, organisation] = await Promise.all([
    db.ledgerPosting.groupBy({
      by: ["accountId", "driverId", "direction"],
      where: { accountId: { in: ["driver_available", "driver_reserved"] }, driverId: { not: null } },
      _sum: { amountMinor: true },
    }),
    db.driverWallet.findMany({ select: { driverId: true, availableMinor: true, reservedMinor: true, updatedAt: true } }),
    db.ledgerEntry.findMany({
      where: { status: { in: ["held", "driver_payable"] }, bookingId: { not: null } },
      select: { id: true, bookingId: true, status: true, totalAmount: true, createdAt: true },
      take: 1000,
      orderBy: { createdAt: "desc" },
    }),
    db.withdrawal.findMany({
      where: { status: { in: ["unknown", "review_required", "processing", "submitted"] } },
      orderBy: { requestedAt: "asc" },
      take: 100,
      select: {
        id: true, reference: true, status: true, kind: true, amountMinor: true, requestedAt: true,
        failureReason: true, driver: { select: { name: true } },
      },
    }),
    ledgerIntegrity(db),
    db.platformConfig.findUnique({
      where: { id: "main" },
      select: { payoutsPaused: true, driverWalletEnabled: true, withdrawalFeeMinor: true, founderSharesJson: true },
    }),
  ]);

  const ledgerByDriver = new Map<string, { availableMinor: number; reservedMinor: number }>();
  for (const row of postings) {
    if (!row.driverId) continue;
    const entry = ledgerByDriver.get(row.driverId) ?? { availableMinor: 0, reservedMinor: 0 };
    const amount = (row._sum.amountMinor ?? 0) * (row.direction === "credit" ? 1 : -1);
    if (row.accountId === "driver_available") entry.availableMinor += amount;
    else entry.reservedMinor += amount;
    ledgerByDriver.set(row.driverId, entry);
  }
  const walletByDriver = new Map(wallets.map((wallet) => [wallet.driverId, wallet]));
  const drift = [...new Set([...ledgerByDriver.keys(), ...walletByDriver.keys()])]
    .map((driverId) => {
      const ledger = ledgerByDriver.get(driverId) ?? { availableMinor: 0, reservedMinor: 0 };
      const wallet = walletByDriver.get(driverId) ?? { availableMinor: 0, reservedMinor: 0, updatedAt: null };
      return {
        driverId,
        ledgerAvailableMinor: ledger.availableMinor,
        walletAvailableMinor: wallet.availableMinor,
        ledgerReservedMinor: ledger.reservedMinor,
        walletReservedMinor: wallet.reservedMinor,
        driftMinor: wallet.availableMinor - ledger.availableMinor,
        reservedDriftMinor: wallet.reservedMinor - ledger.reservedMinor,
        walletUpdatedAt: wallet.updatedAt?.toISOString() ?? null,
      };
    })
    .filter((row) => row.driftMinor !== 0 || row.reservedDriftMinor !== 0);

  const posted = legacyEntries.length
    ? await db.journalEntry.findMany({
        where: { kind: "collection", bookingId: { in: legacyEntries.flatMap((entry) => entry.bookingId ? [entry.bookingId] : []) } },
        select: { bookingId: true },
      })
    : [];
  const postedBookings = new Set(posted.flatMap((entry) => entry.bookingId ? [entry.bookingId] : []));
  const unpostedCollections = legacyEntries.filter((entry) => !!entry.bookingId && !postedBookings.has(entry.bookingId));

  return {
    generatedAt: new Date().toISOString(),
    ledger: integrity,
    walletDrift: drift,
    unpostedCollections: {
      count: unpostedCollections.length,
      totalMinor: unpostedCollections.reduce((sum, entry) => sum + entry.totalAmount * 100, 0),
      entries: unpostedCollections.slice(0, 50).map((entry) => ({
        ledgerEntryId: entry.id,
        bookingId: entry.bookingId,
        status: entry.status,
        amountMinor: entry.totalAmount * 100,
        createdAt: entry.createdAt.toISOString(),
      })),
      note: "Collections recorded before the double-entry ledger was introduced, or a payment confirmed outside the engine. They need a backfill journal before the next close.",
    },
    unresolvedWithdrawals: withdrawals.map((withdrawal) => ({
      id: withdrawal.id,
      reference: withdrawal.reference,
      kind: withdrawal.kind,
      status: withdrawal.status,
      amountMinor: withdrawal.amountMinor,
      requestedAt: withdrawal.requestedAt.toISOString(),
      ageMinutes: Math.round((Date.now() - withdrawal.requestedAt.getTime()) / 60000),
      failureReason: withdrawal.failureReason,
      driver: withdrawal.driver?.name ?? null,
    })),
    controls: organisation,
    healthy: integrity.balanced && drift.length === 0 && unpostedCollections.length === 0,
  };
}
