/**
 * Automated monthly founder settlement and disbursement.
 *
 * Mohammed and Demitrios each hold 50% of distributable profit. Neither founder
 * can change the split, retention policy, beneficiary accounts or ledger alone:
 * policy and beneficiary changes need a second, different listed administrator.
 *
 * Real money movement stays disabled unless every gate is open: an approved
 * policy, an approved settlement with verified provider funds, approved
 * beneficiaries, enough cleared company cash, paused-payouts off, the live
 * payouts flag and the founder auto-disbursement flag.
 */
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import * as daraja from "@/lib/daraja";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { previousNairobiPeriod } from "./money";
import {
  APPROVAL_DAY,
  DEFAULT_DISBURSEMENT_DAY,
  FOUNDER_DEFINITIONS,
  FOUNDER_KEYS,
  RECONCILIATION_LAST_DAY,
  computeFounderAllocation,
  founderName,
  isFounderKey,
  monthlySchedulePhase,
  parseFounderSharesJson,
  validateDisbursementDay,
  validateFounderShares,
  validateRetentionBps,
  type FounderKey,
  type FounderShare,
} from "./founder-policy";
import {
  closeSettlement,
  payDistribution,
  settlementFigures,
} from "./settlement";
import { bankPayoutReadiness, resolveBankPayoutConfig } from "./bank-payout";
import { maskAccount, maskPhone } from "./shared";

type Actor = { id: string; name: string; identifier?: string };

function actorIdentity(actor: Actor): string {
  return (actor.identifier ?? actor.id).toLowerCase();
}

const SYSTEM_ACTOR: Actor = { id: "system", name: "Monthly settlement engine", identifier: "system" };

async function listedAdministrators(): Promise<string[]> {
  const platform = await db.platformConfig.findUnique({ where: { id: "main" }, select: { adminEmails: true } });
  if (!platform) return [];
  try {
    const parsed = JSON.parse(platform.adminEmails);
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string").map((email) => email.toLowerCase())
      : [];
  } catch {
    return [];
  }
}

async function assertSecondApproval(secondApproverEmail: unknown, actor: Actor) {
  const second = text(secondApproverEmail, "Second approver", 5, 200).toLowerCase();
  const admins = await listedAdministrators();
  if (!admins.includes(second)) {
    throw new DriverError(403, "SECOND_APPROVER_REQUIRED", "The second approver must be a listed Mireli administrator.");
  }
  if (second === actorIdentity(actor)) {
    throw new DriverError(409, "SEPARATION_OF_DUTIES", "A different administrator must provide the second approval.");
  }
  return second;
}

// ─── Founder policy (retention + fixed 50/50 split) ──────────────────────────

export type FounderPolicyDto = {
  id: string;
  version: number;
  shares: FounderShare[];
  retentionBps: number;
  disbursementDay: number;
  status: string;
  active: boolean;
  createdBy: string;
  approvedBy: string | null;
  secondApproverId: string | null;
  approvedAt: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  note: string | null;
  createdAt: string;
};

function policyDto(row: {
  id: string; version: number; sharesJson: string; retentionBps: number; disbursementDay: number;
  status: string; active: boolean; createdBy: string; approvedBy: string | null;
  secondApproverId: string | null; approvedAt: Date | null; activatedBy: string | null;
  activatedAt: Date | null; note: string | null; createdAt: Date;
}): FounderPolicyDto {
  return {
    id: row.id,
    version: row.version,
    shares: parseFounderSharesJson(row.sharesJson),
    retentionBps: row.retentionBps,
    disbursementDay: row.disbursementDay,
    status: row.status,
    active: row.active,
    createdBy: row.createdBy,
    approvedBy: row.approvedBy,
    secondApproverId: row.secondApproverId,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    activatedBy: row.activatedBy,
    activatedAt: row.activatedAt?.toISOString() ?? null,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listFounderPolicies() {
  const rows = await db.founderPolicy.findMany({ orderBy: { version: "desc" } });
  return rows.map(policyDto);
}

export async function getActiveFounderPolicy() {
  const row = await db.founderPolicy.findFirst({
    where: { status: "approved", active: true },
    orderBy: { version: "desc" },
  });
  return row ? policyDto(row) : null;
}

export async function createFounderPolicyDraft(body: Record<string, unknown>, actor: Actor) {
  let retentionBps: number;
  let disbursementDay: number;
  let shares: FounderShare[];
  try {
    retentionBps = validateRetentionBps(body.retentionBps ?? 3000);
    disbursementDay = validateDisbursementDay(body.disbursementDay ?? DEFAULT_DISBURSEMENT_DAY);
    shares = body.shares === undefined
      ? FOUNDER_DEFINITIONS.map((share) => ({ ...share }))
      : validateFounderShares(body.shares);
  } catch (error) {
    throw new DriverError(400, "INVALID_FOUNDER_POLICY", error instanceof Error ? error.message : "Founder policy is invalid.");
  }
  const note = typeof body.note === "string" && body.note.trim() ? text(body.note, "Note", 1, 500) : null;
  const created = await db.$transaction(async (tx) => {
    const latest = await tx.founderPolicy.findFirst({ orderBy: { version: "desc" }, select: { version: true } });
    return tx.founderPolicy.create({
      data: {
        version: (latest?.version ?? 0) + 1,
        sharesJson: JSON.stringify(shares),
        retentionBps,
        disbursementDay,
        status: "draft",
        active: false,
        createdBy: actorIdentity(actor),
        note,
      },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_policy_draft",
    entity: "founder_policy",
    entityId: created.id,
    metadata: { version: created.version, retentionBps, disbursementDay, shares },
  });
  return policyDto(created);
}

export async function approveFounderPolicy(id: string, body: Record<string, unknown>, actor: Actor) {
  const secondApprover = await assertSecondApproval(body.secondApproverEmail, actor);
  const updated = await db.$transaction(async (tx) => {
    const policy = await tx.founderPolicy.findUnique({ where: { id } });
    if (!policy) throw new DriverError(404, "NOT_FOUND", "Founder policy not found.");
    if (policy.status !== "draft") throw new DriverError(409, "POLICY_NOT_DRAFT", "Only a draft founder policy can be approved.");
    if (policy.createdBy.toLowerCase() === actorIdentity(actor)) {
      throw new DriverError(409, "SEPARATION_OF_DUTIES", "A different administrator must approve this policy.");
    }
    return tx.founderPolicy.update({
      where: { id: policy.id },
      data: {
        status: "approved",
        approvedBy: actorIdentity(actor),
        secondApproverId: secondApprover,
        approvedAt: new Date(),
      },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_policy_approved",
    entity: "founder_policy",
    entityId: updated.id,
    metadata: { version: updated.version, secondApprover },
  });
  return policyDto(updated);
}

export async function activateFounderPolicy(id: string, actor: Actor) {
  const updated = await db.$transaction(async (tx) => {
    const policy = await tx.founderPolicy.findUnique({ where: { id } });
    if (!policy) throw new DriverError(404, "NOT_FOUND", "Founder policy not found.");
    if (policy.status !== "approved") {
      throw new DriverError(409, "POLICY_NOT_APPROVED", "A founder policy must be approved before it can be activated.");
    }
    await tx.founderPolicy.updateMany({ where: { active: true, id: { not: policy.id } }, data: { active: false } });
    return tx.founderPolicy.update({
      where: { id: policy.id },
      data: { active: true, activatedBy: actorIdentity(actor), activatedAt: new Date() },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_policy_activated",
    entity: "founder_policy",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return policyDto(updated);
}

export async function retireFounderPolicy(id: string, actor: Actor) {
  const updated = await db.$transaction(async (tx) => {
    const policy = await tx.founderPolicy.findUnique({ where: { id } });
    if (!policy) throw new DriverError(404, "NOT_FOUND", "Founder policy not found.");
    if (policy.status === "retired") throw new DriverError(409, "POLICY_ALREADY_RETIRED", "This policy is already retired.");
    return tx.founderPolicy.update({ where: { id: policy.id }, data: { status: "retired", active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_policy_retired",
    entity: "founder_policy",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return policyDto(updated);
}

// ─── Founder beneficiaries (verified payout accounts) ────────────────────────

export type BeneficiaryDto = {
  founderKey: FounderKey;
  name: string;
  method: string;
  destinationMasked: string;
  status: string;
  version: number;
  requestedBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  updatedAt: string | null;
};

function beneficiaryDto(row: {
  founderKey: string; name: string; method: string; phone: string | null;
  bankName: string | null; accountNumber: string | null; status: string; version: number;
  requestedBy: string; approvedBy: string | null; approvedAt: Date | null; updatedAt?: Date | null;
}): BeneficiaryDto {
  const founderKey = isFounderKey(row.founderKey) ? row.founderKey : "mohammed";
  const destinationMasked = row.method === "mpesa" && row.phone
    ? maskPhone(row.phone)
    : row.method === "bank" && row.accountNumber
      ? `${row.bankName ?? "Bank"} ${maskAccount(row.accountNumber)}`
      : "not set";
  return {
    founderKey,
    name: row.name,
    method: row.method,
    destinationMasked,
    status: row.status,
    version: row.version,
    requestedBy: row.requestedBy,
    approvedBy: row.approvedBy,
    approvedAt: row.approvedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

export async function listFounderBeneficiaries() {
  const rows = await db.founderBeneficiary.findMany({ orderBy: { founderKey: "asc" } });
  return rows.map(beneficiaryDto);
}

export async function upsertFounderBeneficiary(body: Record<string, unknown>, actor: Actor) {
  if (!isFounderKey(body.founderKey)) throw new DriverError(400, "INVALID_FOUNDER", "Choose Mohammed or Demitrios.");
  const founderKey = body.founderKey;
  const method = body.method === "bank" ? "bank" : body.method === "mpesa" || body.method === undefined ? "mpesa" : null;
  if (!method) throw new DriverError(400, "INVALID_METHOD", "Payout method must be mpesa or bank.");
  const name = founderName(founderKey);
  let phone: string | null = null;
  let bankName: string | null = null;
  let bankCode: string | null = null;
  let accountName: string | null = null;
  let accountNumber: string | null = null;
  if (method === "mpesa") {
    const raw = text(body.phone, "M-PESA number", 9, 20);
    const normalized = daraja.toMpesaMsISDN(raw);
    if (!normalized) throw new DriverError(400, "INVALID_PHONE", "Enter a valid Safaricom M-PESA number.");
    phone = normalized;
  } else {
    bankName = text(body.bankName, "Bank name", 2, 100);
    bankCode = text(body.bankCode, "Bank code", 2, 20);
    accountName = text(body.accountName, "Account name", 2, 100);
    const account = text(body.accountNumber, "Account number", 4, 34);
    if (!/^[A-Za-z0-9-]+$/.test(account)) throw new DriverError(400, "INVALID_ACCOUNT", "Account number contains invalid characters.");
    accountNumber = account;
  }
  const existing = await db.founderBeneficiary.findUnique({ where: { founderKey } });
  const version = (existing?.version ?? 0) + 1;
  const data = {
    name,
    method,
    phone,
    bankName,
    bankCode,
    accountName,
    accountNumber,
    status: "pending_approval",
    version,
    requestedBy: actorIdentity(actor),
    approvedBy: null,
    secondApproverId: null,
    approvedAt: null,
  };
  const saved = existing
    ? await db.founderBeneficiary.update({ where: { founderKey }, data })
    : await db.founderBeneficiary.create({ data: { founderKey, ...data } });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_beneficiary_requested",
    entity: "founder_beneficiary",
    entityId: founderKey,
    metadata: { method, version },
  });
  return beneficiaryDto(saved);
}

export async function approveFounderBeneficiary(founderKeyInput: unknown, body: Record<string, unknown>, actor: Actor) {
  if (!isFounderKey(founderKeyInput)) throw new DriverError(400, "INVALID_FOUNDER", "Choose Mohammed or Demitrios.");
  const founderKey = founderKeyInput;
  const secondApprover = await assertSecondApproval(body.secondApproverEmail, actor);
  const row = await db.founderBeneficiary.findUnique({ where: { founderKey } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Beneficiary account not found.");
  if (row.status !== "pending_approval") {
    throw new DriverError(409, "BENEFICIARY_NOT_PENDING", "Only a pending beneficiary change can be approved.");
  }
  if (row.requestedBy.toLowerCase() === actorIdentity(actor)) {
    throw new DriverError(409, "SEPARATION_OF_DUTIES", "A different administrator must approve this beneficiary change.");
  }
  const updated = await db.founderBeneficiary.update({
    where: { founderKey },
    data: { status: "approved", approvedBy: actorIdentity(actor), secondApproverId: secondApprover, approvedAt: new Date() },
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_beneficiary_approved",
    entity: "founder_beneficiary",
    entityId: founderKey,
    metadata: { version: updated.version, secondApprover },
  });
  return beneficiaryDto(updated);
}

export async function disableFounderBeneficiary(founderKeyInput: unknown, actor: Actor) {
  if (!isFounderKey(founderKeyInput)) throw new DriverError(400, "INVALID_FOUNDER", "Choose Mohammed or Demitrios.");
  const founderKey = founderKeyInput;
  const row = await db.founderBeneficiary.findUnique({ where: { founderKey } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Beneficiary account not found.");
  const updated = await db.founderBeneficiary.update({ where: { founderKey }, data: { status: "disabled" } });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "finance.founder_beneficiary_disabled",
    entity: "founder_beneficiary",
    entityId: founderKey,
    metadata: { version: updated.version },
  });
  return beneficiaryDto(updated);
}

// ─── Read-only statements, identical for both founders ───────────────────────

type StatementAttemptRow = {
  state: string; resultCode: string | null; receipt: string | null;
  conversationId: string | null; createdAt: Date;
};
type StatementWithdrawalRow = {
  id: string; reference: string; status: string; amountMinor: number; receivedMinor: number;
  requestedAt: Date; submittedAt: Date | null; settledAt: Date | null; failureReason: string | null;
  reviewNote: string | null; attempts?: StatementAttemptRow[];
};
type StatementDistributionRow = {
  id: string; ownerName: string; founderKey: string | null; shareBps: number; amountMinor: number;
  status: string; payoutPhone: string | null; retryCount?: number; paidAt: Date | null;
  failureReason: string | null; createdAt: Date; withdrawals?: StatementWithdrawalRow[];
};
type StatementSettlementRow = {
  id: string; period: string; status: string; collectedMinor: number; driverEarningsMinor: number;
  commissionMinor: number; feesMinor: number; payoutsMinor: number; refundsMinor: number;
  operatingExpensesMinor: number; paymentChargesMinor?: number; taxProvisionsMinor?: number;
  reservesMinor?: number; eligibleProfitMinor?: number; retentionBps?: number; retainedMinor?: number;
  distributableMinor: number; autoClosed?: boolean; driverLiabilityMinor: number; companyCashMinor: number;
  providerFundsVerified: boolean; closedAt: Date | null; closedBy: string | null;
  approvedBy: string | null; createdAt: Date; distributions: StatementDistributionRow[];
};

/** Shared statement shown identically to both founders, with read-only status. */
export function buildFounderStatement(settlement: StatementSettlementRow) {
  const eligibleProfitMinor = settlement.eligibleProfitMinor && settlement.eligibleProfitMinor > 0
    ? settlement.eligibleProfitMinor
    : settlement.distributableMinor + (settlement.retainedMinor ?? 0);
  const retentionBps = settlement.retentionBps ?? 3000;
  const retainedMinor = settlement.retainedMinor ?? Math.max(0, eligibleProfitMinor - settlement.distributableMinor);
  const distributions = [...settlement.distributions];
  const statuses = distributions.map((distribution) => distribution.status);
  let payoutStatus: string;
  if (settlement.distributableMinor <= 0) payoutStatus = "no_distributable_profit";
  else if (distributions.length === 0) payoutStatus = settlement.status === "closed" ? "waiting_for_approval" : "in_progress";
  else if (statuses.every((status) => status === "paid")) payoutStatus = "paid";
  else if (statuses.some((status) => status === "failed")) payoutStatus = "retry_or_reconcile";
  else if (statuses.some((status) => ["submitted", "processing", "unknown", "review_required"].includes(status))) payoutStatus = "in_progress";
  else if (statuses.every((status) => status === "pending")) payoutStatus = "waiting_for_approval";
  else if (statuses.some((status) => status === "approved")) payoutStatus = "approved_waiting_payment";
  else payoutStatus = "in_progress";

  const reconciled = {
    passengerCollectionsMinor: settlement.collectedMinor,
    driverOperatorPayablesMinor: settlement.driverLiabilityMinor,
    driverEarningsInPeriodMinor: settlement.driverEarningsMinor,
    driverPayoutsMinor: settlement.payoutsMinor,
    refundsMinor: settlement.refundsMinor,
    operatingExpensesMinor: settlement.operatingExpensesMinor,
    paymentChargesMinor: settlement.paymentChargesMinor ?? 0,
    taxProvisionsMinor: settlement.taxProvisionsMinor ?? 0,
    reservesMinor: settlement.reservesMinor ?? 0,
    commissionRevenueMinor: settlement.commissionMinor,
    feeRevenueMinor: settlement.feesMinor,
    grossCompanyRevenueMinor: settlement.commissionMinor + settlement.feesMinor,
    eligibleProfitMinor,
    retentionBps,
    retainedMinor,
    distributableToFoundersMinor: settlement.distributableMinor,
    companyClearedCashAtCloseMinor: settlement.companyCashMinor,
    providerFundsVerified: settlement.providerFundsVerified,
  };

  return {
    period: settlement.period,
    settlementId: settlement.id,
    status: settlement.status,
    currency: "KES",
    unit: "minor",
    autoClosed: settlement.autoClosed ?? false,
    closedAt: settlement.closedAt?.toISOString() ?? null,
    closedBy: settlement.closedBy,
    approvedBy: settlement.approvedBy,
    payoutStatus,
    reconciled,
    calculation: {
      formula: "Eligible profit = commission + fees - operating expenses - payment charges - tax provisions - reserves. Distributable to founders = eligible profit - retained amount. Each founder receives 50%; any indivisible remainder is retained.",
      eligibleProfitMinor,
      retentionBps,
      retainedMinor,
      distributableMinor: settlement.distributableMinor,
      splitBps: 5000,
    },
    // Identical entitlement and deduction lines for both founders; per-founder
    // payout status, references and reconciliation records follow.
    founders: FOUNDER_KEYS.map((key) => {
      const distribution = distributions.find((row) => row.founderKey === key) ??
        distributions.find((row) => row.ownerName.toLowerCase() === founderName(key).toLowerCase());
      const latest = distribution?.withdrawals?.[0] ?? null;
      const latestAttempt = latest?.attempts?.[0] ?? null;
      return {
        founderKey: key,
        name: founderName(key),
        shareBps: 5000,
        amountMinor: distribution?.amountMinor ?? 0,
        status: distribution?.status ?? "not_created",
        payoutReference: latest?.reference ?? null,
        payoutStatus: latest?.status ?? null,
        providerReceipt: latestAttempt?.receipt ?? null,
        providerConversationId: latestAttempt?.conversationId ?? null,
        paidAt: distribution?.paidAt?.toISOString() ?? null,
        failureReason: distribution?.failureReason ?? latest?.failureReason ?? null,
        retryCount: distribution?.retryCount ?? 0,
        reconciliationRecords: (distribution?.withdrawals ?? []).map((withdrawal) => ({
          payoutReference: withdrawal.reference,
          amountMinor: withdrawal.amountMinor,
          receivedMinor: withdrawal.receivedMinor,
          status: withdrawal.status,
          failureReason: withdrawal.failureReason,
          reviewNote: withdrawal.reviewNote,
          requestedAt: withdrawal.requestedAt.toISOString(),
          submittedAt: withdrawal.submittedAt?.toISOString() ?? null,
          settledAt: withdrawal.settledAt?.toISOString() ?? null,
          attempts: (withdrawal.attempts ?? []).map((attempt) => ({
            state: attempt.state,
            resultCode: attempt.resultCode,
            receipt: attempt.receipt,
            conversationId: attempt.conversationId,
            createdAt: attempt.createdAt.toISOString(),
          })),
        })),
      };
    }),
  };
}

export async function listFounderStatements() {
  const settlements = await db.settlement.findMany({
    orderBy: { period: "desc" },
    take: 24,
    include: {
      distributions: {
        orderBy: { ownerName: "asc" },
        include: {
          withdrawals: {
            orderBy: { requestedAt: "desc" },
            include: { attempts: { orderBy: { createdAt: "desc" } } },
          },
        },
      },
    },
  });
  return { statements: settlements.map(buildFounderStatement) };
}

// ─── Eligibility and disbursement planning (pure, testable) ──────────────────

export type PlanDistributionInput = {
  id: string;
  ownerName: string;
  founderKey: string | null;
  shareBps: number;
  amountMinor: number;
  status: string;
  retryCount?: number;
  latestWithdrawal?: { status: string; reference?: string | null } | null;
};

export type PlanInput = {
  now: Date;
  settlement: {
    period: string;
    status: string;
    providerFundsVerified: boolean;
    eligibleProfitMinor: number;
    distributableMinor: number;
    retainedMinor: number;
    retentionBps: number;
    distributions: PlanDistributionInput[];
  };
  policy: {
    status: string;
    active: boolean;
    retentionBps: number;
    disbursementDay: number;
    shares: FounderShare[];
  } | null;
  beneficiaries: Record<string, { status: string; method: string } | undefined>;
  companyCashMinor: number;
  env: { autoEnabled: boolean; livePayoutsEnabled: boolean; payoutsPaused: boolean; bankPayoutsEnabled?: boolean };
};

export type PlannedAction = {
  distributionId: string | null;
  founderKey: FounderKey;
  founderName: string;
  amountMinor: number;
  action: "pay" | "retry" | "skip_paid" | "hold" | "blocked";
  reason: string;
};

export type DisbursementPlan = {
  phase: ReturnType<typeof monthlySchedulePhase>;
  status: "ready" | "partially_ready" | "paid" | "in_progress" | "blocked" | "waiting" | "no_distributable_profit";
  reason: string;
  explanation: string;
  actions: PlannedAction[];
};

const IN_FLIGHT_STATES = new Set(["requested", "reserved", "submitted", "processing", "unknown", "review_required"]);

/**
 * Decide what the engine may do now. It never approves a settlement, never
 * resends an in-flight payout and never pays a founder whose account is not
 * verified. Any action list with pay/retry is safe to execute one by one.
 */
export function planFounderDisbursement(input: PlanInput): DisbursementPlan {
  const { settlement, policy } = input;
  const disbursementDay = policy?.disbursementDay ?? DEFAULT_DISBURSEMENT_DAY;
  const phase = monthlySchedulePhase(input.now, disbursementDay);
  const block = (status: DisbursementPlan["status"], reason: string, explanation: string, actions: PlannedAction[] = []): DisbursementPlan => ({
    phase, status, reason, explanation, actions,
  });
  const placeholderActions = (action: PlannedAction["action"], reason: string): PlannedAction[] =>
    FOUNDER_KEYS.map((key) => {
      const distribution = settlement.distributions.find((row) => row.founderKey === key);
      return {
        distributionId: distribution?.id ?? null,
        founderKey: key,
        founderName: founderName(key),
        amountMinor: distribution?.amountMinor ?? 0,
        action,
        reason,
      };
    });

  if (settlement.eligibleProfitMinor <= 0 || settlement.distributableMinor <= 0) {
    return block(
      "no_distributable_profit",
      "NO_DISTRIBUTABLE_PROFIT",
      "There is no distributable profit after all deductions and retention. Neither founder is paid for this period.",
      placeholderActions("blocked", "NO_DISTRIBUTABLE_PROFIT"),
    );
  }
  if (!policy || !policy.active || policy.status !== "approved" || policy.shares.length !== 2) {
    return block(
      "blocked",
      "FOUNDER_POLICY_NOT_APPROVED",
      "The 50/50 founder policy and retention policy must be approved and activated before any payment.",
      placeholderActions("blocked", "FOUNDER_POLICY_NOT_APPROVED"),
    );
  }
  if (settlement.status === "closed") {
    return block(
      "waiting",
      "WAITING_FOR_APPROVAL",
      "The month is closed and reconciled. A second administrator must approve the distribution and verify provider funds before payment.",
      placeholderActions("hold", "WAITING_FOR_APPROVAL"),
    );
  }
  if (settlement.status !== "distributed") {
    return block("blocked", "SETTLEMENT_NOT_APPROVED", "The settlement is not approved for payment.", placeholderActions("blocked", "SETTLEMENT_NOT_APPROVED"));
  }
  if (!settlement.providerFundsVerified) {
    return block("blocked", "PROVIDER_FUNDS_UNVERIFIED", "Provider funds are not verified against the merchant statement.", placeholderActions("blocked", "PROVIDER_FUNDS_UNVERIFIED"));
  }
  if (phase.dayOfMonth < policy.disbursementDay) {
    return block(
      "waiting",
      "WAITING_FOR_DISBURSEMENT_DAY",
      `Automatic settlement runs on day ${policy.disbursementDay}. Today is day ${phase.dayOfMonth}.`,
      placeholderActions("hold", "WAITING_FOR_DISBURSEMENT_DAY"),
    );
  }
  if (input.companyCashMinor < settlement.distributableMinor) {
    return block(
      "blocked",
      "INSUFFICIENT_CLEARED_FUNDS",
      "Cleared company cash is below the founders' distributable amount. Payment waits for reconciliation.",
      placeholderActions("blocked", "INSUFFICIENT_CLEARED_FUNDS"),
    );
  }
  if (!input.env.autoEnabled) {
    return block(
      "blocked",
      "AUTO_DISBURSEMENTS_DISABLED",
      "Automatic founder disbursements are disabled until the approved payout switch is turned on.",
      placeholderActions("blocked", "AUTO_DISBURSEMENTS_DISABLED"),
    );
  }
  if (input.env.payoutsPaused) {
    return block("blocked", "PAYOUTS_PAUSED", "Payouts are paused by finance.", placeholderActions("blocked", "PAYOUTS_PAUSED"));
  }
  if (!input.env.livePayoutsEnabled) {
    return block(
      "blocked",
      "LIVE_PAYOUTS_DISABLED",
      "Live payouts are disabled until verified provider credentials and approvals are configured.",
      placeholderActions("blocked", "LIVE_PAYOUTS_DISABLED"),
    );
  }

  const expected = computeFounderAllocation(settlement.eligibleProfitMinor, policy.retentionBps);
  const mismatch = settlement.distributableMinor !== expected.distributableMinor ||
    settlement.retainedMinor !== expected.retainedMinor ||
    settlement.retentionBps !== policy.retentionBps ||
    FOUNDER_KEYS.some((key) => {
      const row = settlement.distributions.find((distribution) => distribution.founderKey === key);
      return !row || row.amountMinor !== expected.perFounderMinor || row.shareBps !== 5000;
    });
  if (mismatch) {
    return block(
      "blocked",
      "STATEMENT_MISMATCH",
      "The settlement figures do not match the approved policy. Reconcile the statement before paying.",
      placeholderActions("blocked", "STATEMENT_MISMATCH"),
    );
  }

  const actions: PlannedAction[] = FOUNDER_DEFINITIONS.map((definition) => {
    const distribution = settlement.distributions.find((row) => row.founderKey === definition.key);
    if (!distribution) {
      return {
        distributionId: null, founderKey: definition.key, founderName: definition.name,
        amountMinor: expected.perFounderMinor, action: "blocked", reason: "DISTRIBUTION_MISSING",
      };
    }
    const base = {
      distributionId: distribution.id,
      founderKey: definition.key,
      founderName: definition.name,
      amountMinor: distribution.amountMinor,
    };
    const latest = distribution.latestWithdrawal ?? null;
    if (distribution.status === "paid" || latest?.status === "succeeded") {
      return { ...base, action: "skip_paid", reason: "ALREADY_PAID" };
    }
    if (latest && IN_FLIGHT_STATES.has(latest.status)) {
      return { ...base, action: "hold", reason: "PAYOUT_IN_FLIGHT" };
    }
    if (distribution.status === "submitted" || distribution.status === "processing") {
      return { ...base, action: "hold", reason: "PAYOUT_IN_FLIGHT" };
    }
    const retry = distribution.status === "failed" || latest?.status === "failed";
    if (!retry && distribution.status !== "approved") {
      return { ...base, action: "blocked", reason: "INVALID_DISTRIBUTION_STATE" };
    }
    if (retry && latest?.status && latest.status !== "failed") {
      return { ...base, action: "hold", reason: "RECONCILIATION_REQUIRED" };
    }
    const beneficiary = input.beneficiaries[definition.key];
    if (!beneficiary || beneficiary.status !== "approved") {
      return { ...base, action: "blocked", reason: "BENEFICIARY_NOT_APPROVED" };
    }
    if (beneficiary.method === "bank") {
      if (!input.env.bankPayoutsEnabled) {
        return { ...base, action: "blocked", reason: "BANK_TRANSFER_NOT_CONFIGURED" };
      }
      return { ...base, action: retry ? "retry" : "pay", reason: retry ? "RETRY_AFTER_FAILURE" : "APPROVED_AND_DUE" };
    }
    if (beneficiary.method !== "mpesa") {
      return { ...base, action: "blocked", reason: "BENEFICIARY_NOT_APPROVED" };
    }
    return { ...base, action: retry ? "retry" : "pay", reason: retry ? "RETRY_AFTER_FAILURE" : "APPROVED_AND_DUE" };
  });

  const payable = actions.filter((action) => action.action === "pay" || action.action === "retry").length;
  const blocked = actions.filter((action) => action.action === "blocked").length;
  const held = actions.filter((action) => action.action === "hold").length;
  const paid = actions.filter((action) => action.action === "skip_paid").length;
  if (payable > 0) {
    return block(
      blocked > 0 ? "partially_ready" : "ready",
      blocked > 0 ? "PARTIALLY_READY" : "READY_FOR_PAYMENT",
      blocked > 0
        ? "Eligible entitlements can be paid now. Blocked founder entitlements stay preserved until their condition is fixed."
        : "Both entitlements are approved, funded and due for payment.",
      actions,
    );
  }
  if (paid === actions.length) {
    return block("paid", "BOTH_FOUNDERS_PAID", "Both founder entitlements are already paid. No further payment is sent.", actions);
  }
  if (held > 0) {
    return block("in_progress", "PAYOUT_IN_FLIGHT", "One or more payouts are pending, delayed or need reconciliation. The engine will not double-pay.", actions);
  }
  return block(
    "blocked",
    actions.find((action) => action.action === "blocked")?.reason ?? "BLOCKED",
    "No founder payment can be sent until the blocked conditions are resolved.",
    actions,
  );
}

// ─── Monthly automation ──────────────────────────────────────────────────────

export type MonthlyRunResult = {
  period: string;
  phase: DisbursementPlan["phase"];
  status: DisbursementPlan["status"] | "closed_for_reconciliation";
  reason: string;
  explanation: string;
  autoClosed: boolean;
  plan: DisbursementPlan;
  results: {
    distributionId: string | null;
    founderKey: FounderKey;
    founderName: string;
    action: string;
    ok: boolean;
    duplicate?: boolean;
    payoutReference?: string;
    payoutStatus?: string;
    error?: string;
    errorCode?: string;
  }[];
  statement: ReturnType<typeof buildFounderStatement> | null;
};

const STATEMENT_INCLUDE = {
  distributions: {
    orderBy: { ownerName: "asc" },
    include: {
      withdrawals: {
        orderBy: { requestedAt: "desc" },
        include: { attempts: { orderBy: { createdAt: "desc" } } },
      },
    },
  },
} satisfies Prisma.SettlementInclude;

/**
 * Monthly job. Closes the previous month if needed, then on/after the policy
 * disbursement day pays only eligible entitlements. Safe to call repeatedly:
 * paid founders are skipped, in-flight payouts are held and failed ones can be
 * retried without touching the successful founder.
 */
export async function runMonthlyFounderSettlement(options: { now?: Date; actor?: Actor } = {}): Promise<MonthlyRunResult> {
  const now = options.now ?? new Date();
  const period = previousNairobiPeriod(now);
  const actor = options.actor ?? SYSTEM_ACTOR;
  const activePolicyRow = await db.founderPolicy.findFirst({ where: { status: "approved", active: true }, orderBy: { version: "desc" } });
  const activePolicy = activePolicyRow ? policyDto(activePolicyRow) : null;
  const disbursementDay = activePolicy?.disbursementDay ?? DEFAULT_DISBURSEMENT_DAY;
  const phase = monthlySchedulePhase(now, disbursementDay);

  let autoClosed = false;
  let existing = await db.settlement.findUnique({ where: { period }, include: STATEMENT_INCLUDE });
  if (!existing && phase.phase === "reconciliation") {
    const explanation = `The reconciliation window is open on days 1–${RECONCILIATION_LAST_DAY}. The previous month closes on day ${APPROVAL_DAY} after reconciliation ends.`;
    const plan: DisbursementPlan = {
      phase, status: "waiting", reason: "RECONCILIATION_WINDOW_OPEN", explanation,
      actions: FOUNDER_KEYS.map((key) => ({
        distributionId: null, founderKey: key, founderName: founderName(key), amountMinor: 0,
        action: "hold", reason: "RECONCILIATION_WINDOW_OPEN",
      })),
    };
    return {
      period, phase, status: "waiting", reason: "RECONCILIATION_WINDOW_OPEN", explanation,
      autoClosed: false, plan, results: [], statement: null,
    };
  }
  if (!existing) {
    try {
      const closed = await closeSettlement({ period, autoClosed: true }, actor, { now });
      autoClosed = !closed.duplicate;
      existing = await db.settlement.findUnique({ where: { period }, include: STATEMENT_INCLUDE });
    } catch (error) {
      if (error instanceof DriverError) {
        const plan: DisbursementPlan = {
          phase, status: "blocked", reason: error.code, explanation: error.message,
          actions: FOUNDER_KEYS.map((key) => ({
            distributionId: null, founderKey: key, founderName: founderName(key), amountMinor: 0,
            action: "blocked", reason: error.code,
          })),
        };
        return {
          period, phase, status: "blocked", reason: error.code, explanation: error.message,
          autoClosed: false, plan, results: [], statement: null,
        };
      }
      throw error;
    }
  }
  if (!existing) {
    throw new DriverError(503, "SETTLEMENT_UNAVAILABLE", "The monthly settlement could not be loaded after closing.");
  }

  // Settled statement is available even when payment is not yet due/allowed.
  const statementBefore = buildFounderStatement(existing as never);
  const beneficiaries = await db.founderBeneficiary.findMany();
  const beneficiaryMap: Record<string, { status: string; method: string }> = {};
  for (const beneficiary of beneficiaries) beneficiaryMap[beneficiary.founderKey] = { status: beneficiary.status, method: beneficiary.method };
  const platform = await db.platformConfig.findUnique({ where: { id: "main" }, select: { payoutsPaused: true } });

  let companyCashMinor = existing.companyCashMinor;
  try {
    const fresh = await settlementFigures(period);
    companyCashMinor = fresh.companyCashMinor;
  } catch {
    // Fall back to the guarded figure stored at close if the live read fails.
  }

  const plan = planFounderDisbursement({
    now,
    settlement: {
      period: existing.period,
      status: existing.status,
      providerFundsVerified: existing.providerFundsVerified,
      eligibleProfitMinor: existing.eligibleProfitMinor ?? existing.distributableMinor + existing.retainedMinor,
      distributableMinor: existing.distributableMinor,
      retainedMinor: existing.retainedMinor,
      retentionBps: existing.retentionBps,
      distributions: existing.distributions.map((distribution) => ({
        id: distribution.id,
        ownerName: distribution.ownerName,
        founderKey: distribution.founderKey,
        shareBps: distribution.shareBps,
        amountMinor: distribution.amountMinor,
        status: distribution.status,
        retryCount: distribution.retryCount,
        latestWithdrawal: distribution.withdrawals[0]
          ? { status: distribution.withdrawals[0].status, reference: distribution.withdrawals[0].reference }
          : null,
      })),
    },
    policy: activePolicy ? {
      status: activePolicy.status,
      active: activePolicy.active,
      retentionBps: activePolicy.retentionBps,
      disbursementDay: activePolicy.disbursementDay,
      shares: activePolicy.shares,
    } : null,
    beneficiaries: beneficiaryMap,
    companyCashMinor,
    env: {
      autoEnabled: process.env.MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED === "true",
      livePayoutsEnabled: process.env.MPESA_LIVE_PAYOUTS_ENABLED === "true",
      payoutsPaused: platform?.payoutsPaused === true,
      bankPayoutsEnabled: bankPayoutReadiness(resolveBankPayoutConfig()).ready,
    },
  });

  const results: MonthlyRunResult["results"] = [];
  if (plan.status === "ready" || plan.status === "partially_ready") {
    for (const action of plan.actions) {
      if (action.action !== "pay" && action.action !== "retry") continue;
      if (!action.distributionId) continue;
      try {
        const paid = await payDistribution(action.distributionId, {}, actor);
        results.push({
          distributionId: action.distributionId,
          founderKey: action.founderKey,
          founderName: action.founderName,
          action: action.action,
          ok: true,
          duplicate: paid.duplicate,
          payoutReference: paid.withdrawalReference,
          payoutStatus: paid.status,
        });
      } catch (error) {
        results.push({
          distributionId: action.distributionId,
          founderKey: action.founderKey,
          founderName: action.founderName,
          action: action.action,
          ok: false,
          error: error instanceof DriverError ? error.message : "The payout could not be started.",
          errorCode: error instanceof DriverError ? error.code : "PAYOUT_FAILED",
        });
      }
    }
  }

  const after = await db.settlement.findUnique({ where: { period }, include: STATEMENT_INCLUDE });
  const finalStatement = after ? buildFounderStatement(after as never) : statementBefore;
  const failed = results.filter((result) => !result.ok);
  const explanation = failed.length > 0
    ? `${plan.explanation} ${failed.length} founder payout could not be started; that entitlement is preserved for safe retry.`
    : plan.explanation;
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.id === SYSTEM_ACTOR.id ? "system" : "finance",
    action: "finance.founder_monthly_run",
    entity: "settlement",
    entityId: existing.id,
    metadata: { period, autoClosed, planStatus: plan.status, reason: plan.reason, results },
  });
  return {
    period,
    phase,
    status: failed.length > 0 ? "partially_ready" : plan.status,
    reason: failed.length > 0 ? "PAYOUT_START_FAILED" : plan.reason,
    explanation,
    autoClosed,
    plan,
    results,
    statement: finalStatement,
  };
}

