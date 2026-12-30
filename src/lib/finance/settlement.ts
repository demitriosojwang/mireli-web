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
} from "./money";
import { submitBankWithdrawal, submitWithdrawal, withdrawalReference } from "./withdrawals";
import { bankDestinationLabel, bankPayoutReadiness, resolveBankPayoutConfig, validateBankBeneficiary } from "./bank-payout";
import {
  DEFAULT_DISBURSEMENT_DAY,
  FOUNDER_DEFINITIONS,
  computeFounderAllocation,
  parseFounderSharesJson,
  type FounderShare as PolicyFounderShare,
} from "./founder-policy";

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
  paymentChargesMinor: number;
  taxProvisionsMinor: number;
  reservesMinor: number;
  /** Eligible profit after all deductions, before the retention split. */
  eligibleProfitMinor: number;
  /** Backwards-compatible alias of eligibleProfitMinor for older callers. */
  distributableMinor: number;
  driverLiabilityMinor: number;
  companyCashMinor: number;
  restrictedMinor: number;
};

type SettlementPolicy = {
  shares: PolicyFounderShare[];
  retentionBps: number;
  disbursementDay: number;
  source: "active_policy" | "proposed_default";
};

/** Active approved policy, or the proposed 30% / 50-50 default before approval. */
export async function resolveSettlementPolicy(): Promise<SettlementPolicy> {
  const active = await db.founderPolicy.findFirst({
    where: { status: "approved", active: true },
    orderBy: { version: "desc" },
  });
  if (active) {
    const shares = parseFounderSharesJson(active.sharesJson);
    if (shares.length === 2) {
      return {
        shares,
        retentionBps: active.retentionBps,
        disbursementDay: active.disbursementDay,
        source: "active_policy",
      };
    }
  }
  return {
    shares: FOUNDER_DEFINITIONS.map((share) => ({ ...share })),
    retentionBps: 3000,
    disbursementDay: DEFAULT_DISBURSEMENT_DAY,
    source: "proposed_default",
  };
}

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
  const taxProvision = normalBalance("tax_provision", lifetimeTotals);
  const commissionMinor = periodTotals.mireli_commission_revenue.creditMinor;
  const feesMinor = periodTotals.mireli_platform_fees_revenue.creditMinor + periodTotals.mireli_payout_fees_revenue.creditMinor;
  const operatingExpensesMinor = periodTotals.operating_expense.debitMinor;
  const paymentChargesMinor = periodTotals.payment_charges_expense.debitMinor;
  const taxProvisionsMinor = periodTotals.tax_provision.creditMinor;
  const reservesMinor = periodTotals.company_reserves.creditMinor;
  const eligibleProfitMinor = Math.max(
    0,
    commissionMinor + feesMinor - operatingExpensesMinor - paymentChargesMinor - taxProvisionsMinor - reservesMinor,
  );
  const restrictedMinor = liabilities.totalMinor + unsettled + founderPayable + clearingBalance + taxProvision;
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
    paymentChargesMinor,
    taxProvisionsMinor,
    reservesMinor,
    eligibleProfitMinor,
    distributableMinor: eligibleProfitMinor,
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
  paymentChargesMinor?: number;
  taxProvisionsMinor?: number;
  reservesMinor?: number;
  eligibleProfitMinor?: number;
  retentionBps?: number;
  retainedMinor?: number;
  distributableMinor: number;
  autoClosed?: boolean;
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
  founderKey?: string | null;
  shareBps: number;
  amountMinor: number;
  status: string;
  payoutPhone: string | null;
  retryCount?: number;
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
    paymentChargesMinor: settlement.paymentChargesMinor ?? 0,
    taxProvisionsMinor: settlement.taxProvisionsMinor ?? 0,
    reservesMinor: settlement.reservesMinor ?? 0,
    eligibleProfitMinor: settlement.eligibleProfitMinor ?? settlement.distributableMinor,
    retentionBps: settlement.retentionBps ?? 3000,
    retainedMinor: settlement.retainedMinor ?? 0,
    distributableMinor: settlement.distributableMinor,
    autoClosed: settlement.autoClosed ?? false,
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
      founderKey: distribution.founderKey ?? null,
      shareBps: distribution.shareBps,
      amountMinor: distribution.amountMinor,
      status: distribution.status,
      payoutPhone: distribution.payoutPhone,
      retryCount: distribution.retryCount ?? 0,
      paidAt: distribution.paidAt?.toISOString() ?? null,
      failureReason: distribution.failureReason,
    })),
  };
}

/** Preview a close without writing anything. */
export async function previewSettlement(period?: string) {
  const target = period || previousNairobiPeriod();
  const { end } = nairobiMonthRange(target);
  const [figures, policy] = await Promise.all([settlementFigures(target), resolveSettlementPolicy()]);
  const allocation = computeFounderAllocation(figures.eligibleProfitMinor, policy.retentionBps);
  return {
    period: target,
    endedAt: end.toISOString(),
    figures,
    shares: policy.shares,
    policySource: policy.source,
    retentionBps: allocation.retentionBps,
    retainedMinor: allocation.retainedMinor,
    eligibleProfitMinor: allocation.eligibleProfitMinor,
    distributableMinor: allocation.distributableMinor,
    distributions: allocation.shares.map((row) => ({
      key: row.key,
      name: row.name,
      shareBps: row.shareBps,
      amountMinor: row.amountMinor,
    })),
    freeCompanyCashMinor: figures.companyCashMinor,
    canDistribute: figures.companyCashMinor >= allocation.distributableMinor && allocation.distributableMinor > 0,
    note: "Eligible profit = commission + fees - operating expenses - payment charges - tax provisions - reserves. It never includes driver earnings, unsettled fares or gross collections. The retention policy is applied after eligible profit; any indivisible remainder is retained.",
  };
}

/** Close a period. Idempotent: closing a closed period returns it. */
export async function closeSettlement(
  body: Record<string, unknown>,
  actor: { id: string; name: string; identifier?: string },
  options: { now?: Date } = {},
) {
  const now = options.now ?? new Date();
  const period = typeof body.period === "string" && body.period ? body.period : previousNairobiPeriod(now);
  const { end } = nairobiMonthRange(period);
  if (end.getTime() > now.getTime() + 3_600_000) {
    throw new DriverError(400, "PERIOD_NOT_CLOSED", "This financial period has not ended yet.");
  }
  const existing = await db.settlement.findUnique({ where: { period }, include: { distributions: true } });
  if (existing) return { duplicate: true, settlement: settlementDto(existing, existing.distributions) };

  await config();
  const integrity = await ledgerIntegrity(db);
  if (!integrity.balanced) {
    throw new DriverError(409, "LEDGER_UNBALANCED", "The ledger is not balanced. Reconcile before closing the period.");
  }
  const [figures, policy] = await Promise.all([settlementFigures(period), resolveSettlementPolicy()]);
  const allocation = computeFounderAllocation(figures.eligibleProfitMinor, policy.retentionBps);
  if (allocation.distributableMinor > figures.companyCashMinor) {
    throw new DriverError(
      409,
      "RECONCILIATION_REQUIRED",
      `Founders' distributable ${formatMinor(allocation.distributableMinor)} exceeds uncommitted company cash ${formatMinor(Math.max(0, figures.companyCashMinor))}. Reconcile collections and liabilities first.`,
    );
  }
  const distributions = allocation.shares.map((row) => ({
    key: row.key,
    name: row.name,
    shareBps: row.shareBps,
    amountMinor: row.amountMinor,
  }));
  const providerFundsVerified = body.providerFundsVerified === true;
  const autoClosed = body.autoClosed === true;

  const settlement = await db.$transaction(async (tx) => {
    const created = await tx.settlement.create({
      data: {
        period,
        status: "closed",
        ...figures,
        eligibleProfitMinor: allocation.eligibleProfitMinor,
        retentionBps: allocation.retentionBps,
        retainedMinor: allocation.retainedMinor,
        distributableMinor: allocation.distributableMinor,
        autoClosed,
        providerFundsVerified,
        closedAt: now,
        closedBy: actor.identifier ?? actor.id,
        ...(distributions.length && allocation.distributableMinor > 0
          ? {
              distributions: {
                create: distributions.map((distribution) => ({
                  ownerName: distribution.name,
                  founderKey: distribution.key,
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
        metadata: JSON.stringify({
          period, figures, policySource: policy.source, retentionBps: allocation.retentionBps,
          retainedMinor: allocation.retainedMinor, distributableMinor: allocation.distributableMinor,
          distributions: distributions.length, providerFundsVerified, autoClosed,
        }),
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
    metadata: { period, distributableMinor: allocation.distributableMinor, retainedMinor: allocation.retainedMinor },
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

const IN_FLIGHT_WITHDRAWAL_STATES = ["requested", "reserved", "submitted", "processing", "unknown", "review_required"];

/** Send one approved founder distribution through the payout engine.
 *  Failed distributions can be retried once the previous withdrawal is
 *  definitively failed. A succeeded or in-flight withdrawal is never resent. */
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
  let previousWithdrawal: { id: string; status: string; reference: string } | null = null;
  if (distribution.withdrawalId) {
    previousWithdrawal = await db.withdrawal.findUnique({ where: { id: distribution.withdrawalId } });
    if (previousWithdrawal) {
      if (previousWithdrawal.status === "succeeded" || IN_FLIGHT_WITHDRAWAL_STATES.includes(previousWithdrawal.status)) {
        return { duplicate: true, withdrawalReference: previousWithdrawal.reference, status: previousWithdrawal.status };
      }
      if (previousWithdrawal.status !== "failed") {
        throw new DriverError(409, "DISTRIBUTION_NOT_RETRYABLE", "This distribution payout cannot be retried until finance reconciles it.");
      }
    }
  }
  const isRetry = distribution.status === "failed";
  if (distribution.status !== "approved" && !isRetry) {
    throw new DriverError(409, "DISTRIBUTION_NOT_APPROVED", "Only an approved or failed distribution can be paid.");
  }
  if (isRetry && previousWithdrawal?.status !== "failed") {
    throw new DriverError(409, "DISTRIBUTION_NOT_RETRYABLE", "The previous payout must be confirmed failed before retrying.");
  }
  if (!distribution.settlement.providerFundsVerified) {
    throw new DriverError(409, "PROVIDER_FUNDS_UNVERIFIED", "Confirm the merchant statement before paying a distribution.");
  }

  // Prefer the approved beneficiary record for a named founder. Legacy rows
  // without a founderKey can still use an explicitly supplied phone.
  let phone: string | null = null;
  let bankDestination: string | null = null;
  if (distribution.founderKey) {
    const beneficiary = await db.founderBeneficiary.findUnique({ where: { founderKey: distribution.founderKey } });
    if (!beneficiary || beneficiary.status !== "approved") {
      throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", `Approve ${distribution.ownerName}'s payout account before paying.`);
    }
    if (beneficiary.method === "bank") {
      const readiness = bankPayoutReadiness(resolveBankPayoutConfig());
      if (!readiness.ready) {
        throw new DriverError(503, "BANK_TRANSFER_NOT_CONFIGURED", `${readiness.reason} No money was sent.`);
      }
      const details = {
        founderKey: distribution.founderKey,
        bankName: beneficiary.bankName,
        bankCode: beneficiary.bankCode,
        accountName: beneficiary.accountName,
        accountNumber: beneficiary.accountNumber,
      };
      const invalid = validateBankBeneficiary(details);
      if (invalid) throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", invalid);
      bankDestination = bankDestinationLabel(details);
    } else {
      if (beneficiary.method !== "mpesa" || !beneficiary.phone) {
        throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", "The founder payout account is not usable.");
      }
      phone = beneficiary.phone;
    }
  } else {
    const supplied = text(body.payoutPhone, "Founder M-PESA number", 9, 20);
    phone = daraja.toMpesaMsISDN(supplied);
  }
  if (!phone && !bankDestination) throw new DriverError(400, "INVALID_PHONE", "Enter a valid Safaricom M-PESA number.");
  // Driver withdrawal release must never implicitly authorize founder disbursements.
  if (phone && process.env.MIRELI_FOUNDER_MPESA_PAYOUTS_ENABLED !== "true") {
    const creds = await daraja.resolveDaraja();
    if (creds.mode !== "mock") throw new DriverError(503, "FOUNDER_PAYOUTS_DISABLED", "Founder M-Pesa distributions require separate release approval.");
  }
  if (distribution.amountMinor % 100 !== 0) {
    throw new DriverError(409, "INVALID_PAYOUT", "Distribution amounts must be whole shillings.");
  }
  const feeMinor = Math.min(platform.withdrawalFeeMinor, Math.max(0, distribution.amountMinor - 100));
  if (feeMinor % 100 !== 0) throw new DriverError(409, "INVALID_FEE_POLICY", "The payout fee must be whole shillings.");
  const attemptNumber = (distribution.retryCount ?? 0) + 1;
  const payoutPhone = phone ?? bankDestination!;

  let withdrawal: { id: string };
  try {
    withdrawal = await db.$transaction(async (tx) => {
      const claimed = await tx.founderDistribution.updateMany({
        where: {
          id: distribution.id,
          status: distribution.status,
          withdrawalId: distribution.withdrawalId ?? null,
        },
        data: { status: "submitted", payoutPhone, failureReason: null },
      });
      if (claimed.count !== 1) throw new DriverError(409, "DISTRIBUTION_CHANGED", "Refresh the distribution before paying it.");
      const created = await tx.withdrawal.create({
        data: {
          reference: withdrawalReference(),
          kind: "founder",
          founderDistributionId: distribution.id,
          idempotencyKey: `${distribution.id}:${attemptNumber}`,
          amountMinor: distribution.amountMinor,
          feeMinor,
          receivedMinor: distribution.amountMinor - feeMinor,
          status: "reserved",
          destinationPhone: payoutPhone,
          reservedAt: new Date(),
        },
      });
      await postJournal(tx, {
        sourceKey: `distribution_reserve:${created.id}`,
        kind: "distribution",
        description: `Founder distribution ${distribution.ownerName} (${distribution.settlement.period}) attempt ${attemptNumber}`,
        actorId: actor.id,
        actorRole: "admin",
        withdrawalId: created.id,
        founderDistributionId: distribution.id,
        settlementId: distribution.settlementId,
        postings: [
          { account: "founder_distributions_payable", direction: "debit", amountMinor: distribution.amountMinor },
          { account: "payout_clearing", direction: "credit", amountMinor: distribution.amountMinor },
        ],
      });
      await tx.founderDistribution.update({
        where: { id: distribution.id },
        data: { withdrawalId: created.id, retryCount: attemptNumber },
      });
      return created;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await db.withdrawal.findFirst({
        where: { founderDistributionId: distribution.id },
        orderBy: { requestedAt: "desc" },
      });
      if (raced) return { duplicate: true, withdrawalReference: raced.reference, status: raced.status };
    }
    throw error;
  }

  try {
    if (bankDestination) await submitBankWithdrawal(withdrawal.id);
    else await submitWithdrawal(withdrawal.id);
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
    metadata: { withdrawalReference: current.reference, amountMinor: current.amountMinor, attemptNumber, retry: isRetry },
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
