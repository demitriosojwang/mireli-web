/**
 * Monthly company settlement and founder distributions (Africa/Nairobi).
 *
 * Two guards make it impossible for a distribution to consume other people's
 * money:
 *   1. distributable profit is revenue minus operating expenses, never gross
 *      collections;
 *   2. at closing, distributable must fit inside the company's free cash —
 *      collections minus every outstanding liability (driver available,
 *      reserved, unsettled fares, approved distributions, funds in transit).
 *
 * An approved distribution is a recorded liability before any money moves, and
 * the payout itself reuses the withdrawal engine (reservation, capability
 * callback, verification, reversal on failure).
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import * as daraja from "@/lib/daraja";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import {
  accountTotals,
  driverLiabilities,
  ledgerIntegrity,
  normalBalance,
  postJournal,
} from "./ledger";
import {
  assertMinor,
  formatMinor,
  nairobiMonthRange,
  previousNairobiPeriod,
  splitByBps,
} from "./money";
import { submitWithdrawal, withdrawalReference } from "./withdrawals";

type Client = Prisma.TransactionClient;

export type FounderShare = { name: string; shareBps: number };

export function founderShares(json: string | null | undefined): FounderShare[] {
  if (!json) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "The founder distribution policy is not valid JSON.");
  }
  if (!Array.isArray(parsed)) throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "The founder distribution policy must be a list.");
  const shares = parsed.map((row) => {
    if (!row || typeof row !== "object") throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "Each founder share needs a name and basis points.");
    const record = row as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const shareBps = record.shareBps;
    if (name.length < 2 || typeof shareBps !== "number" || !Number.isInteger(shareBps) || shareBps < 0 || shareBps > 10000) {
      throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "Each founder share needs a name and whole basis points.");
    }
    return { name, shareBps };
  });
  if (!shares.length) return [];
  if (shares.reduce((sum, share) => sum + share.shareBps, 0) !== 10000) {
    throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "Founder shares must total 100%.");
  }
  return shares;
}

async function config() {
  const config = await db.platformConfig.findUnique({ where: { id: "main" } });
  if (!config) throw new DriverError(503, "PLATFORM_NOT_CONFIGURED", "Settlement requires platform configuration.");
  return config;
}

type SettlementTotals = {
  collectedMinor: number;
  driverEarningsMinor: number;
  commissionMinor: number;
  feesMinor: number;
  payoutsMinor: number;
  refundsMinor: number;
  operatingExpensesMinor: number;
  distributableMinor: number;
  driverLiabilityMinor: number;
  companyCashMinor: number;
  restrictedMinor: number;
};

/** Read-only projection of a period, shared by the preview and the close. */
export async function settlementFigures(period: string): Promise<SettlementTotals> {
  const { start, end } = nairobiMonthRange(period);
  const [periodTotals, lifetimeTotals, liabilities, withdrawals, payouts, refunds] = await Promise.all([
    accountTotals(db, { from: start, to: end }),
    accountTotals(db),
    driverLiabilities(db),
    accountTotals(db, { from: start, to: end, kind: "withdrawal_settlement" }),
    db.withdrawal.aggregate({
      where: { kind: "driver", status: "succeeded", settledAt: { gte: start, lt: end } },
      _sum: { amountMinor: true },
    }),
    db.refundRecord.aggregate({
      where: { status: "completed", completedAt: { gte: start, lt: end } },
      _sum: { amount: true },
    }),
  ]);
  const collectionsBalance = normalBalance("passenger_collections", lifetimeTotals);
  const clearingBalance = normalBalance("payout_clearing", lifetimeTotals);
  const unsettled = normalBalance("unsettled_fare_liability", lifetimeTotals);
  const founderPayable = normalBalance("founder_distributions_payable", lifetimeTotals);
  const commissionMinor = periodTotals.mireli_commission_revenue.creditMinor;
  const feesMinor = periodTotals.mireli_platform_fees_revenue.creditMinor + periodTotals.mireli_payout_fees_revenue.creditMinor;
  const operatingExpensesMinor = periodTotals.operating_expense.debitMinor;
  const distributableMinor = Math.max(0, commissionMinor + feesMinor - operatingExpensesMinor);
  const restrictedMinor = liabilities.totalMinor + unsettled + founderPayable + clearingBalance;
  const freeCompanyCashMinor = collectionsBalance - restrictedMinor;
  void withdrawals;
  return {
    collectedMinor: periodTotals.passenger_collections.debitMinor,
    driverEarningsMinor: periodTotals.driver_available.creditMinor,
    commissionMinor,
    feesMinor,
    payoutsMinor: payouts._sum.amountMinor ?? 0,
    refundsMinor: (refunds._sum.amount ?? 0) * 100,
    operatingExpensesMinor,
    distributableMinor,
    driverLiabilityMinor: liabilities.totalMinor,
    companyCashMinor: freeCompanyCashMinor,
    restrictedMinor,
  };
}

function settlementDto(settlement: {
  id: string;
  period: string;
  status: string;
  collectedMinor: number;
  driverEarningsMinor: number;
  commissionMinor: number;
  feesMinor: number;
  payoutsMinor: number;
  refundsMinor: number;
  operatingExpensesMinor: number;
  distributableMinor: number;
  driverLiabilityMinor: number;
  companyCashMinor: number;
  providerFundsVerified: boolean;
  closedAt: Date | null;
  closedBy: string | null;
  approvedBy: string | null;
  createdAt: Date;
}, distributions: {
  id: string;
  ownerName: string;
  shareBps: number;
  amountMinor: number;
  status: string;
  payoutPhone: string | null;
  paidAt: Date | null;
  failureReason: string | null;
}[] = []) {
  return {
    id: settlement.id,
    period: settlement.period,
    status: settlement.status,
    collectedMinor: settlement.collectedMinor,
    driverEarningsMinor: settlement.driverEarningsMinor,
    commissionMinor: settlement.commissionMinor,
    feesMinor: settlement.feesMinor,
    payoutsMinor: settlement.payoutsMinor,
    refundsMinor: settlement.refundsMinor,
    operatingExpensesMinor: settlement.operatingExpensesMinor,
    distributableMinor: settlement.distributableMinor,
    driverLiabilityMinor: settlement.driverLiabilityMinor,
    companyCashMinor: settlement.companyCashMinor,
    providerFundsVerified: settlement.providerFundsVerified,
    closedAt: settlement.closedAt?.toISOString() ?? null,
    closedBy: settlement.closedBy,
    approvedBy: settlement.approvedBy,
    createdAt: settlement.createdAt.toISOString(),
    distributions: distributions.map((distribution) => ({
      id: distribution.id,
      ownerName: distribution.ownerName,
      shareBps: distribution.shareBps,
      amountMinor: distribution.amountMinor,
      status: distribution.status,
      payoutPhone: distribution.payoutPhone,
      paidAt: distribution.paidAt?.toISOString() ?? null,
      failureReason: distribution.failureReason,
    })),
  };
}

/** Preview a close without writing anything. */
export async function previewSettlement(period?: string) {
  const target = period || previousNairobiPeriod();
  const { end } = nairobiMonthRange(target);
  const figures = await settlementFigures(target);
  const shares = founderShares((await config()).founderSharesJson);
  const wholeMinor = Math.floor(figures.distributableMinor / 100) * 100;
  // Split in whole shillings so every founder payout is a whole-shilling
  // amount and the parts still add back to the distributable total.
  const distributions = shares.length && wholeMinor > 0
    ? splitByBps(wholeMinor / 100, shares).map((row) => ({ ...row, amountMinor: row.amountMinor * 100 }))
    : [];
  return {
    period: target,
    endedAt: end.toISOString(),
    figures,
    shares,
    distributions,
    freeCompanyCashMinor: figures.companyCashMinor,
    canDistribute: figures.companyCashMinor >= wholeMinor && wholeMinor > 0 && shares.length > 0,
    note: "Distributable profit is commission and fees minus operating expenses. It never includes driver earnings or unsettled passenger fares.",
  };
}

/** Close a period. Idempotent: closing a closed period returns it. */
export async function closeSettlement(body: Record<string, unknown>, actor: { id: string; name: string; identifier?: string }) {
  const period = typeof body.period === "string" && body.period ? body.period : previousNairobiPeriod();
  const { end } = nairobiMonthRange(period);
  if (end.getTime() > Date.now() + 3_600_000) {
    throw new DriverError(400, "PERIOD_NOT_CLOSED", "This financial period has not ended yet.");
  }
  const existing = await db.settlement.findUnique({ where: { period }, include: { distributions: true } });
  if (existing) return { duplicate: true, settlement: settlementDto(existing, existing.distributions) };

  const platform = await config();
  const integrity = await ledgerIntegrity(db);
  if (!integrity.balanced) {
    throw new DriverError(409, "LEDGER_UNBALANCED", "The ledger is not balanced. Reconcile before closing the period.");
  }
  const figures = await settlementFigures(period);
  const wholeMinor = Math.floor(figures.distributableMinor / 100) * 100;
  if (wholeMinor > figures.companyCashMinor) {
    throw new DriverError(
      409,
      "RECONCILIATION_REQUIRED",
      `Distributable profit ${formatMinor(wholeMinor)} exceeds uncommitted company cash ${formatMinor(Math.max(0, figures.companyCashMinor))}. Reconcile collections and liabilities first.`,
    );
  }
  const shares = founderShares(platform.founderSharesJson);
  // A period can be closed before the founders' policy is recorded; it simply
  // creates no distribution rows and cannot be approved until the policy exists.
  const distributions = wholeMinor > 0 && shares.length
    ? splitByBps(wholeMinor / 100, shares).map((row) => ({ ...row, amountMinor: row.amountMinor * 100 }))
    : [];
  const providerFundsVerified = body.providerFundsVerified === true;

  const settlement = await db.$transaction(async (tx) => {
    const created = await tx.settlement.create({
      data: {
        period,
        status: "closed",
        ...figures,
        distributableMinor: wholeMinor,
        providerFundsVerified,
        closedAt: new Date(),
        closedBy: actor.identifier ?? actor.id,
        ...(distributions.length
          ? {
              distributions: {
                create: distributions.map((distribution) => ({
                  ownerName: distribution.name,
                  shareBps: distribution.shareBps,
                  amountMinor: distribution.amountMinor,
                })),
              },
            }
          : {}),
      },
      include: { distributions: true },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorName: actor.name,
        actorRole: "finance",
        action: "finance.settlement_closed",
        entity: "settlement",
        entityId: created.id,
        metadata: JSON.stringify({ period, figures, distributions: distributions.length, providerFundsVerified }),
      },
    });
    return created;
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "admin",
    action: "money.settlement_closed",
    entity: "settlement",
    entityId: settlement.id,
    metadata: { period, distributableMinor: wholeMinor },
  });
  return { duplicate: false, settlement: settlementDto(settlement, settlement.distributions) };
}

/** Approve a closed settlement for distribution. Two different people are
 *  required: the caller and a second listed administrator. */
export async function approveSettlement(
  settlementId: string,
  body: Record<string, unknown>,
  actor: { id: string; name: string; identifier?: string },
) {
  const platform = await config();
  const secondApprover = text(body.secondApproverEmail, "Second approver", 5, 200).toLowerCase();
  let admins: string[] = [];
  try {
    admins = (JSON.parse(platform.adminEmails) as string[]).map((email) => email.toLowerCase());
  } catch {
    admins = [];
  }
  if (!admins.includes(secondApprover)) {
    throw new DriverError(403, "SECOND_APPROVER_REQUIRED", "The second approver must be a listed Mireli administrator.");
  }
  const actorIdentity = (actor.identifier ?? actor.id).toLowerCase();
  if (secondApprover === actorIdentity) {
    throw new DriverError(409, "SEPARATION_OF_DUTIES", "A different administrator must approve the distribution.");
  }
  const settlement = await db.settlement.findUnique({ where: { id: settlementId }, include: { distributions: true } });
  if (!settlement) throw new DriverError(404, "NOT_FOUND", "Settlement not found.");
  if (settlement.status === "distributed") return { duplicate: true, settlement: settlementDto(settlement, settlement.distributions) };
  if (settlement.status !== "closed") throw new DriverError(409, "SETTLEMENT_NOT_CLOSED", "Close the period before approving it.");
  if (!settlement.distributions.length || settlement.distributableMinor <= 0) {
    throw new DriverError(409, "NOTHING_TO_DISTRIBUTE", "This period has no distributable profit under the approved policy.");
  }
  if (!settlement.providerFundsVerified && body.providerFundsVerified === true) {
    await db.settlement.update({ where: { id: settlement.id }, data: { providerFundsVerified: true } });
    settlement.providerFundsVerified = true;
  }
  if (!settlement.providerFundsVerified) {
    throw new DriverError(409, "PROVIDER_FUNDS_UNVERIFIED", "Confirm the M-PESA merchant statement before approving distributions.");
  }
  const totalMinor = settlement.distributions.reduce((sum, distribution) => sum + distribution.amountMinor, 0);

  const updated = await db.$transaction(async (tx) => {
    await postJournal(tx, {
      sourceKey: `settlement:${settlement.id}`,
      kind: "settlement",
      description: `Approved founder distribution for ${settlement.period}`,
      actorId: actor.id,
      actorRole: "admin",
      settlementId: settlement.id,
      postings: [
        { account: "mireli_operating_funds", direction: "debit", amountMinor: totalMinor },
        { account: "founder_distributions_payable", direction: "credit", amountMinor: totalMinor },
      ],
    });
    const claimed = await tx.settlement.updateMany({
      where: { id: settlement.id, status: "closed" },
      data: { status: "distributed", approvedBy: actor.identifier ?? actor.id },
    });
    if (claimed.count !== 1) throw new DriverError(409, "SETTLEMENT_CHANGED", "Another administrator changed this settlement.");
    await tx.founderDistribution.updateMany({
      where: { settlementId: settlement.id, status: "pending" },
      data: {
        status: "approved",
        approvedBy: actor.identifier ?? actor.id,
        approvedAt: new Date(),
        secondApproverId: secondApprover,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorName: actor.name,
        actorRole: "finance",
        action: "finance.settlement_approved",
        entity: "settlement",
        entityId: settlement.id,
        metadata: JSON.stringify({ secondApprover, totalMinor }),
      },
    });
    return tx.settlement.findUniqueOrThrow({ where: { id: settlement.id }, include: { distributions: true } });
  });
  return { duplicate: false, settlement: settlementDto(updated, updated.distributions) };
}

/** Send one approved founder distribution through the payout engine. */
export async function payDistribution(
  distributionId: string,
  body: Record<string, unknown>,
  actor: { id: string; name: string; identifier?: string },
) {
  const platform = await config();
  const distribution = await db.founderDistribution.findUnique({
    where: { id: distributionId },
    include: { settlement: true },
  });
  if (!distribution) throw new DriverError(404, "NOT_FOUND", "Distribution not found.");
  if (distribution.withdrawalId) {
    const existing = await db.withdrawal.findUnique({ where: { id: distribution.withdrawalId } });
    if (existing) return { duplicate: true, withdrawalReference: existing.reference, status: existing.status };
  }
  if (distribution.status !== "approved") {
    throw new DriverError(409, "DISTRIBUTION_NOT_APPROVED", "Only an approved distribution can be paid.");
  }
  if (!distribution.settlement.providerFundsVerified) {
    throw new DriverError(409, "PROVIDER_FUNDS_UNVERIFIED", "Confirm the merchant statement before paying a distribution.");
  }
  const phone = daraja.toMpesaMsISDN(text(body.payoutPhone, "Founder M-PESA number", 9, 20));
  if (!phone) throw new DriverError(400, "INVALID_PHONE", "Enter a valid Safaricom M-PESA number.");
  if (distribution.amountMinor % 100 !== 0) {
    throw new DriverError(409, "INVALID_PAYOUT", "Distribution amounts must be whole shillings.");
  }
  const feeMinor = Math.min(platform.withdrawalFeeMinor, Math.max(0, distribution.amountMinor - 100));
  if (feeMinor % 100 !== 0) throw new DriverError(409, "INVALID_FEE_POLICY", "The payout fee must be whole shillings.");

  const withdrawal = await db.$transaction(async (tx) => {
    const claimed = await tx.founderDistribution.updateMany({
      where: { id: distribution.id, status: "approved", withdrawalId: null },
      data: { status: "submitted", payoutPhone: phone },
    });
    if (claimed.count !== 1) throw new DriverError(409, "DISTRIBUTION_CHANGED", "Refresh the distribution before paying it.");
    const created = await tx.withdrawal.create({
      data: {
        reference: withdrawalReference(),
        kind: "founder",
        amountMinor: distribution.amountMinor,
        feeMinor,
        receivedMinor: distribution.amountMinor - feeMinor,
        status: "reserved",
        destinationPhone: phone,
        reservedAt: new Date(),
      },
    });
    await postJournal(tx, {
      sourceKey: `distribution_reserve:${distribution.id}`,
      kind: "distribution",
      description: `Founder distribution ${distribution.ownerName} (${distribution.settlement.period})`,
      actorId: actor.id,
      actorRole: "admin",
      withdrawalId: created.id,
      settlementId: distribution.settlementId,
      postings: [
        { account: "founder_distributions_payable", direction: "debit", amountMinor: distribution.amountMinor },
        { account: "payout_clearing", direction: "credit", amountMinor: distribution.amountMinor },
      ],
    });
    await tx.founderDistribution.update({ where: { id: distribution.id }, data: { withdrawalId: created.id } });
    return created;
  });

  try {
    await submitWithdrawal(withdrawal.id);
  } catch (error) {
    const attempts = await db.withdrawalAttempt.count({ where: { withdrawalId: withdrawal.id } });
    await db.withdrawal.update({
      where: { id: withdrawal.id },
      data: {
        status: attempts ? "review_required" : "reserved",
        failureReason: error instanceof DriverError ? error.message : "The payout could not be submitted.",
        reviewNote: "Founder distribution payout needs finance attention.",
      },
    });
    await db.founderDistribution.update({
      where: { id: distribution.id },
      data: { failureReason: error instanceof Error ? error.message : "Submission failed." },
    });
    throw error;
  }
  const current = await db.withdrawal.findUniqueOrThrow({ where: { id: withdrawal.id } });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "admin",
    action: "money.founder_distribution_submitted",
    entity: "founder_distribution",
    entityId: distribution.id,
    metadata: { withdrawalReference: current.reference, amountMinor: current.amountMinor },
  });
  return { duplicate: false, withdrawalReference: current.reference, status: current.status };
}

/** Operating costs are recorded through the ledger, never typed into a
 *  balance. They reduce what can be distributed and the company's free cash. */
export async function recordOperatingExpense(body: Record<string, unknown>, actor: { id: string; name: string }) {
  const amountMinor = assertMinor(body.amountMinor, "Amount", 100);
  if (amountMinor % 100 !== 0) throw new DriverError(400, "INVALID_AMOUNT", "Expenses are recorded in whole shillings.");
  const description = text(body.description, "Description", 5, 200);
  const clientRequestId = text(body.clientRequestId, "Request ID", 8, 100);
  const figures = await settlementFigures(previousNairobiPeriod());
  if (amountMinor > figures.companyCashMinor) {
    throw new DriverError(409, "INSUFFICIENT_COMPANY_CASH", `Uncommitted company cash is ${formatMinor(Math.max(0, figures.companyCashMinor))}.`);
  }
  const journal = await db.$transaction(async (tx) => {
    const posted = await postJournal(tx, {
      sourceKey: `expense:${clientRequestId}`,
      kind: "expense",
      description,
      actorId: actor.id,
      actorRole: "admin",
      postings: [
        { account: "operating_expense", direction: "debit", amountMinor },
        { account: "passenger_collections", direction: "credit", amountMinor },
      ],
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorName: actor.name,
        actorRole: "finance",
        action: "finance.operating_expense",
        entity: "journal_entry",
        entityId: posted.id,
        metadata: JSON.stringify({ amountMinor, description }),
      },
    });
    return posted;
  });
  return { ok: true, reference: journal.reference, duplicate: journal.duplicate };
}

export async function listSettlements() {
  const settlements = await db.settlement.findMany({
    orderBy: { period: "desc" },
    take: 24,
    include: { distributions: true },
  });
  return { settlements: settlements.map((settlement) => settlementDto(settlement, settlement.distributions)) };
}

export type { SettlementTotals };
