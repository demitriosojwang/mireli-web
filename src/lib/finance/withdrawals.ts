/**
 * Driver-initiated withdrawals and provider payouts.
 *
 * The lifecycle (state-machines.ts WITHDRAWAL_MACHINE):
 *   requested → reserved → submitted → processing → succeeded
 *                                              ↘ failed (funds released)
 *                                              ↘ unknown (funds stay reserved)
 *   unknown / review_required → succeeded | failed, only by reconciliation
 *   succeeded → reversed, only for a provider reversal
 *
 * Money is reserved before the provider is called, a private unguessable
 * capability authenticates the async result, and an ambiguous outcome never
 * releases or resends funds on its own.
 */
import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import * as daraja from "@/lib/daraja";
import { audit } from "@/lib/audit";
import { DriverError, integer, text } from "@/lib/driver/errors";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import { assertMinor, formatMinor } from "./money";
import { adjustWallet } from "./wallet";
import { postJournal } from "./ledger";
import { maskPhone } from "./shared";
import {
  bankDestinationLabel,
  bankPayoutReadiness,
  resolveBankPayoutConfig,
  submitBankPayout,
  validateBankBeneficiary,
} from "./bank-payout";

type Client = Prisma.TransactionClient;
const ACTIVE_ATTEMPT_STATES = ["submitted", "processing", "unknown"] as const;

function nairobiDayStart(): Date {
  const date = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Nairobi" });
  return new Date(`${date}T00:00:00+03:00`);
}

export function withdrawalReference(): string {
  return `WD-${randomBytes(5).toString("hex").toUpperCase()}`;
}

export type WithdrawalDto = {
  id: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  receivedMinor: number;
  status: string;
  destinationMasked: string;
  requestedAt: string;
  settledAt: string | null;
  failureReason: string | null;
  receipt: string | null;
  providerReference: string | null;
  supportReference: string;
};

type WithdrawalRow = {
  id: string;
  reference: string;
  amountMinor: number;
  feeMinor: number;
  receivedMinor: number;
  status: string;
  destinationPhone: string;
  requestedAt: Date;
  settledAt: Date | null;
  failureReason: string | null;
};

export async function withdrawalDto(row: WithdrawalRow, attempt?: { receipt: string | null; conversationId: string | null } | null): Promise<WithdrawalDto> {
  const provider = attempt ?? (await db.withdrawalAttempt.findFirst({
    where: { withdrawalId: row.id },
    orderBy: { createdAt: "desc" },
    select: { receipt: true, conversationId: true },
  }));
  return {
    id: row.id,
    reference: row.reference,
    amountMinor: row.amountMinor,
    feeMinor: row.feeMinor,
    receivedMinor: row.receivedMinor,
    status: row.status,
    destinationMasked: maskPhone(row.destinationPhone),
    requestedAt: row.requestedAt.toISOString(),
    settledAt: row.settledAt?.toISOString() ?? null,
    failureReason: row.failureReason,
    receipt: provider?.receipt ?? null,
    providerReference: provider?.conversationId ?? null,
    supportReference: row.reference,
  };
}

/** Provider readiness is checked before a driver's funds are reserved. */
async function resolvePayoutContext() {
  const creds = await daraja.resolveDaraja();
  const demo = isLocalDemoEnabled() && creds.mode === "mock";
  const base = creds.callbackBaseUrl.replace(/\/+$/, "");
  if (!demo) {
    if (creds.mode !== "live") {
      throw new DriverError(503, "PAYOUT_NOT_CONFIGURED", "Withdrawals are unavailable until the M-Pesa payout account is configured. Your balance is not affected.");
    }
    if (process.env.MPESA_LIVE_PAYOUTS_ENABLED !== "true") {
      throw new DriverError(503, "LIVE_PAYOUTS_DISABLED", "Live withdrawals are unavailable until Safaricom B2C provisioning and release approval are complete. Your balance is not affected.");
    }
    // B2C was requested but is not independently verified as an approved
    // product on the app. Never reserve a driver's funds until the owner has
    // confirmed B2C approval and the dedicated payout initiator.
    const approvedList = process.env.MPESA_APPROVED_PRODUCTS;
    const b2cApproved =
      process.env.MPESA_B2C_PRODUCT_APPROVED === "true" ||
      (approvedList !== undefined &&
        approvedList.trim() !== "" &&
        approvedList.split(",").map((value) => value.trim().toLowerCase()).includes("b2c"));
    if (!b2cApproved) {
      throw new DriverError(503, "B2C_NOT_APPROVED", "Withdrawals are unavailable until the B2C product is approved and verified. Your balance is not affected.");
    }
    if (!base.startsWith("https://")) {
      throw new DriverError(503, "PAYOUT_NOT_READY", "A verified HTTPS payout callback is required before withdrawals can open.");
    }
    if (!daraja.driverPayoutProviderReady(creds)) {
      throw new DriverError(503, "PAYOUT_NOT_READY", "The M-Pesa initiator and production credentials are not ready. Your balance is not affected.");
    }
  }
  let callbackToken: string | null = null;
  if (!demo) {
    try {
      callbackToken = new URL(daraja.callbackUrls(creds).b2cResult).searchParams.get("mireli_token");
    } catch {
      callbackToken = null;
    }
    if (!callbackToken) throw new DriverError(503, "PAYOUT_NOT_READY", "Payout callback authorization is not configured.");
  }
  return { creds, demo, base, callbackToken };
}

/**
 * Reserve a driver's funds and send the payout. `clientRequestId` is the
 * idempotency key: a retry from a flaky phone returns the original withdrawal
 * instead of paying twice.
 */
export async function requestWithdrawal(driverId: string, body: Record<string, unknown>) {
  const clientRequestId = text(body.clientRequestId, "Request ID", 8, 100);
  const amountMinor = assertMinor(body.amountMinor, "Amount");
  if (amountMinor % 100 !== 0) throw new DriverError(400, "INVALID_AMOUNT", "Withdrawals are made in whole shillings.");

  const existing = await db.withdrawal.findUnique({
    where: { driverId_idempotencyKey: { driverId, idempotencyKey: clientRequestId } },
  });
  if (existing) return { duplicate: true, withdrawal: await withdrawalDto(existing) };

  const config = await db.platformConfig.findUnique({ where: { id: "main" } });
  if (!config) throw new DriverError(503, "PLATFORM_NOT_CONFIGURED", "Withdrawals require operations setup.");
  if (!config.driverWalletEnabled) {
    throw new DriverError(409, "WALLET_DISABLED", "This account settles earnings per completed trip. Update the app to withdraw from your wallet.");
  }
  if (config.payoutsPaused) {
    throw new DriverError(503, "PAYOUTS_PAUSED", "Withdrawals are temporarily paused. Your balance is safe and will be available again.");
  }
  if (amountMinor < config.withdrawalMinMinor) {
    throw new DriverError(400, "AMOUNT_TOO_LOW", `The minimum withdrawal is ${formatMinor(config.withdrawalMinMinor)}.`);
  }
  if (amountMinor > config.withdrawalMaxMinor) {
    throw new DriverError(400, "AMOUNT_TOO_HIGH", `The maximum withdrawal is ${formatMinor(config.withdrawalMaxMinor)}.`);
  }
  const feeMinor = assertMinor(config.withdrawalFeeMinor, "Withdrawal fee", 0, amountMinor - 1);
  if (feeMinor % 100 !== 0) throw new DriverError(409, "INVALID_FEE_POLICY", "The withdrawal fee must be whole shillings.");
  const receivedMinor = amountMinor - feeMinor;

  const driver = await db.driver.findUnique({
    where: { id: driverId },
    select: {
      mpesaNumber: true,
      status: true,
      payoutDestination: { select: { id: true, phone: true, status: true, version: true } },
    },
  });
  if (!driver) throw new DriverError(404, "NOT_FOUND", "Driver account not found.");
  if (driver.status !== "active") throw new DriverError(403, "DRIVER_INACTIVE", "Your account cannot withdraw while it is suspended or inactive.");
  const destination = driver.payoutDestination;
  if (!destination || destination.status !== "approved" || destination.phone !== driver.mpesaNumber) {
    throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", "Verify your M-Pesa payout number before withdrawing.");
  }

  // Never reserve funds the platform cannot actually send.
  const provider = await resolvePayoutContext();

  let withdrawalId: string;
  try {
    withdrawalId = await db.$transaction(async (tx) => {
      await tx.driverWallet.upsert({ where: { driverId }, create: { driverId }, update: {} });
      await tx.$queryRaw`SELECT "driverId" FROM "DriverWallet" WHERE "driverId" = ${driverId} FOR UPDATE`;
      const wallet = await tx.driverWallet.findUniqueOrThrow({ where: { driverId } });
      if (wallet.availableMinor < amountMinor) {
        throw new DriverError(409, "INSUFFICIENT_BALANCE", `Your available balance is ${formatMinor(wallet.availableMinor)}.`);
      }
      const dayStart = nairobiDayStart();
      const today = await tx.withdrawal.findMany({
        where: { driverId, requestedAt: { gte: dayStart }, status: { notIn: ["failed", "reversed"] } },
        select: { amountMinor: true },
      });
      if (today.length >= config.withdrawalDailyCount) {
        throw new DriverError(429, "WITHDRAWAL_LIMIT", "You have reached today's withdrawal limit. Try again tomorrow.");
      }
      const used = today.reduce((sum, row) => sum + row.amountMinor, 0);
      if (used + amountMinor > config.withdrawalDailyLimitMinor) {
        throw new DriverError(429, "WITHDRAWAL_LIMIT", `Today's remaining withdrawal limit is ${formatMinor(Math.max(0, config.withdrawalDailyLimitMinor - used))}.`);
      }
      const created = await tx.withdrawal.create({
        data: {
          reference: withdrawalReference(),
          kind: "driver",
          driverId,
          amountMinor,
          feeMinor,
          receivedMinor,
          status: "requested",
          idempotencyKey: clientRequestId,
          destinationPhone: destination.phone,
          destinationId: destination.id,
          destinationVersion: destination.version,
        },
      });
      await postJournal(tx, {
        sourceKey: `withdrawal_reserve:${created.id}`,
        kind: "withdrawal",
        description: `Reserve ${formatMinor(amountMinor)} for withdrawal ${created.reference}`,
        actorId: driverId,
        actorRole: "driver",
        withdrawalId: created.id,
        postings: [
          { account: "driver_available", driverId, direction: "debit", amountMinor },
          { account: "driver_reserved", driverId, direction: "credit", amountMinor },
        ],
      });
      await adjustWallet(tx, driverId, { availableMinor: -amountMinor, reservedMinor: amountMinor });
      await tx.withdrawal.updateMany({ where: { id: created.id, status: "requested" }, data: { status: "reserved", reservedAt: new Date() } });
      return created.id;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await db.withdrawal.findUnique({ where: { driverId_idempotencyKey: { driverId, idempotencyKey: clientRequestId } } });
      if (raced) return { duplicate: true, withdrawal: await withdrawalDto(raced) };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") {
      throw new DriverError(409, "WITHDRAWAL_CONFLICT", "Another withdrawal was processed at the same time. Refresh and try again.");
    }
    throw error;
  }

  await audit({
    actorId: driverId,
    actorName: "Driver",
    actorRole: "driver",
    action: "money.withdrawal_requested",
    entity: "withdrawal",
    entityId: withdrawalId,
    metadata: { amountMinor, feeMinor, destination: maskPhone(destination.phone) },
  });

  try {
    await submitWithdrawal(withdrawalId);
  } catch (error) {
    // The provider may have accepted the transfer even though this call failed.
    // Keep the reservation and mark the outcome unknown for reconciliation.
    await db.withdrawal.updateMany({
      where: { id: withdrawalId, status: { in: ["reserved", "submitted", "processing"] } },
      data: {
        status: "unknown",
        failureReason: error instanceof DriverError ? error.message : "The transfer result is unknown. Finance will reconcile before any retry.",
      },
    });
  }
  const current = await db.withdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
  return { duplicate: false, withdrawal: await withdrawalDto(current) };
}

/** Submit a reserved founder bank withdrawal through the approved bank adapter. */
export async function submitBankWithdrawal(withdrawalId: string): Promise<boolean> {
  const withdrawal = await db.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!withdrawal) throw new DriverError(404, "NOT_FOUND", "Withdrawal not found.");
  if (withdrawal.status === "succeeded") return true;
  if (withdrawal.status !== "reserved") throw new DriverError(409, "WITHDRAWAL_NOT_READY", "This withdrawal is not waiting to be sent.");
  if (withdrawal.kind !== "founder" || !withdrawal.founderDistributionId) {
    throw new DriverError(409, "WITHDRAWAL_NOT_READY", "Only a founder distribution can use the bank payout adapter.");
  }
  const active = await db.withdrawalAttempt.count({ where: { withdrawalId, state: { in: [...ACTIVE_ATTEMPT_STATES] } } });
  if (active > 0) throw new DriverError(409, "WITHDRAWAL_IN_FLIGHT", "This withdrawal already has a provider submission.");
  if (withdrawal.receivedMinor % 100 !== 0) throw new DriverError(409, "INVALID_PAYOUT", "Payout amounts must be whole shillings.");

  const distribution = await db.founderDistribution.findUnique({ where: { id: withdrawal.founderDistributionId } });
  if (!distribution?.founderKey) throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", "The founder payout account is not usable.");
  const beneficiary = await db.founderBeneficiary.findUnique({ where: { founderKey: distribution.founderKey } });
  if (!beneficiary || beneficiary.status !== "approved" || beneficiary.method !== "bank") {
    throw new DriverError(409, "BENEFICIARY_NOT_APPROVED", "Approve the founder bank payout account before paying.");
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
  const config = resolveBankPayoutConfig();
  const readiness = bankPayoutReadiness(config);
  if (!readiness.ready) {
    throw new DriverError(503, "BANK_TRANSFER_NOT_CONFIGURED", `${readiness.reason} No money was sent.`);
  }

  const capability = randomBytes(32).toString("hex");
  const originatorId = `MR-${randomBytes(8).toString("hex")}`;
  const claimed = await db.withdrawal.updateMany({
    where: { id: withdrawalId, status: "reserved" },
    data: { status: "submitted", submittedAt: new Date() },
  });
  if (claimed.count !== 1) throw new DriverError(409, "WITHDRAWAL_CHANGED", "Refresh the withdrawal before sending it again.");
  const attempt = await db.withdrawalAttempt.create({
    data: {
      withdrawalId,
      callbackHash: createHash("sha256").update(capability).digest("hex"),
      receiverPhone: bankDestinationLabel(details),
      amountMinor: withdrawal.receivedMinor,
      state: "submitted",
      originatorId,
    },
  });

  let result;
  try {
    result = await submitBankPayout(
      { reference: withdrawal.reference, founderKey: distribution.founderKey, amountMinor: withdrawal.receivedMinor, beneficiary: details },
      { config },
    );
  } catch (error) {
    result = {
      state: "unknown" as const,
      receipt: null,
      providerReference: null,
      resultCode: "UNKNOWN",
      resultDesc: error instanceof Error ? error.message : "The bank payout result is unknown.",
    };
  }

  if (result.state === "succeeded" && result.receipt) {
    await db.$transaction(async (tx) => {
      const current = await tx.withdrawalAttempt.findUnique({ where: { id: attempt.id } });
      if (!current || ["succeeded", "failed"].includes(current.state)) return;
      const updated = await tx.withdrawalAttempt.updateMany({
        where: { id: attempt.id, state: { in: ["submitted", "processing"] } },
        data: {
          state: "succeeded",
          resultCode: result.resultCode,
          receipt: result.receipt,
          conversationId: result.providerReference ?? null,
          originatorId: result.providerReference ?? current.originatorId,
        },
      });
      if (updated.count !== 1) throw new DriverError(409, "RESULT_CONFLICT", "Refresh the payout state before settling it.");
      await completeWithdrawal(tx, withdrawal, result.receipt);
    });
    return true;
  }

  const definitiveFailure = result.state === "failed";
  await db.$transaction(async (tx) => {
    const current = await tx.withdrawalAttempt.findUnique({ where: { id: attempt.id } });
    if (!current || ["succeeded", "failed"].includes(current.state)) return;
    await tx.withdrawalAttempt.updateMany({
      where: { id: attempt.id, state: { in: ["submitted", "processing"] } },
      data: {
        state: definitiveFailure ? "failed" : "unknown",
        conversationId: result.providerReference ?? null,
        originatorId: result.providerReference ?? current.originatorId,
        resultCode: result.resultCode,
      },
    });
    if (definitiveFailure) {
      await releaseReservedFunds(tx, withdrawal, result.resultDesc || "The bank rejected the transfer.");
    } else {
      await tx.withdrawal.updateMany({
        where: { id: withdrawalId, status: { in: ["submitted", "processing"] } },
        data: { status: result.state === "processing" ? "processing" : "unknown", failureReason: result.resultDesc },
      });
    }
  });
  await audit({
    actorId: "system",
    actorName: "Bank payout service",
    actorRole: "system",
    action: "money.withdrawal_submitted",
    entity: "withdrawal",
    entityId: withdrawalId,
    metadata: { provider: config.provider, resultCode: result.resultCode, state: result.state },
  });
  return true;
}

/** Submit a reserved withdrawal exactly once. */
export async function submitWithdrawal(withdrawalId: string): Promise<boolean> {
  const withdrawal = await db.withdrawal.findUnique({ where: { id: withdrawalId } });
  if (!withdrawal) throw new DriverError(404, "NOT_FOUND", "Withdrawal not found.");
  if (withdrawal.status === "succeeded") return true;
  if (withdrawal.status !== "reserved") throw new DriverError(409, "WITHDRAWAL_NOT_READY", "This withdrawal is not waiting to be sent.");
  const active = await db.withdrawalAttempt.count({ where: { withdrawalId, state: { in: [...ACTIVE_ATTEMPT_STATES] } } });
  if (active > 0) throw new DriverError(409, "WITHDRAWAL_IN_FLIGHT", "This withdrawal already has a provider submission.");
  if (withdrawal.receivedMinor % 100 !== 0) throw new DriverError(409, "INVALID_PAYOUT", "Payout amounts must be whole shillings.");

  const { demo, base, callbackToken } = await resolvePayoutContext();
  if (withdrawal.kind === "founder" && !demo && process.env.MIRELI_FOUNDER_MPESA_PAYOUTS_ENABLED !== "true") {
    throw new DriverError(503, "FOUNDER_PAYOUTS_DISABLED", "Founder M-Pesa distributions require separate release approval.");
  }
  const capability = randomBytes(32).toString("hex");
  const originatorId = `MR-${randomBytes(8).toString("hex")}`;
  const claimed = await db.withdrawal.updateMany({
    where: { id: withdrawalId, status: "reserved" },
    data: { status: "submitted", submittedAt: new Date() },
  });
  if (claimed.count !== 1) throw new DriverError(409, "WITHDRAWAL_CHANGED", "Refresh the withdrawal before sending it again.");
  const attempt = await db.withdrawalAttempt.create({
    data: {
      withdrawalId,
      callbackHash: createHash("sha256").update(capability).digest("hex"),
      receiverPhone: withdrawal.destinationPhone,
      amountMinor: withdrawal.receivedMinor,
      state: "submitted",
      originatorId,
    },
  });

  let result: daraja.DarajaResultCode;
  try {
    result = await daraja.b2c({
      receiverPhone: withdrawal.destinationPhone,
      amount: withdrawal.receivedMinor / 100,
      remarks: `Mireli withdrawal ${withdrawal.reference}`,
      originatorId,
      resultUrl: demo ? undefined : `${base}/api/pay/mpesa/withdrawal-result/${capability}?mireli_token=${callbackToken}`,
      timeoutUrl: demo ? undefined : `${base}/api/pay/mpesa/withdrawal-result/${capability}?timeout=1&mireli_token=${callbackToken}`,
    });
  } catch {
    result = { resultCode: "UNKNOWN", resultDesc: "The provider could not be reached. Reconcile before retrying." };
  }

  if (result.settled && result.resultCode === daraja.RESULT_CODES.SUCCESS) {
    if (!demo) throw new Error("Synchronous settlement is restricted to the local simulator.");
    await finalizeWithdrawal(attempt.id, {
      ResultCode: result.resultCode,
      ConversationID: result.conversationId,
      OriginatorConversationID: result.originatorId,
      TransactionID: result.receipt,
      ResultParameters: {
        ResultParameter: [
          { Key: "TransactionAmount", Value: withdrawal.receivedMinor / 100 },
          { Key: "ReceiverPartyPublicName", Value: withdrawal.destinationPhone },
        ],
      },
    });
    return true;
  }

  const accepted = result.resultCode === "ACCEPTED" && !!result.conversationId;
  const definitiveFailure = !accepted && result.resultCode !== "UNKNOWN" && result.resultCode !== "TIMEOUT" &&
    result.resultCode !== daraja.RESULT_CODES.TIMEOUT;
  await db.$transaction(async (tx) => {
    const current = await tx.withdrawalAttempt.findUnique({ where: { id: attempt.id } });
    if (!current || ["succeeded", "failed"].includes(current.state)) return;
    await tx.withdrawalAttempt.updateMany({
      where: { id: attempt.id, state: { in: ["submitted", "processing"] } },
      data: {
        state: accepted ? "processing" : definitiveFailure ? "failed" : "unknown",
        conversationId: result.conversationId ?? null,
        originatorId: result.originatorId ?? current.originatorId,
        resultCode: result.resultCode,
      },
    });
    if (definitiveFailure) {
      await releaseReservedFunds(tx, withdrawal, result.resultDesc || "The provider rejected the transfer.");
    } else {
      await tx.withdrawal.updateMany({
        where: { id: withdrawalId, status: { in: ["submitted", "processing"] } },
        data: { status: accepted ? "processing" : "unknown", failureReason: accepted ? null : result.resultDesc },
      });
    }
  });
  await audit({
    actorId: "system",
    actorName: "Payout service",
    actorRole: "system",
    action: "money.withdrawal_submitted",
    entity: "withdrawal",
    entityId: withdrawalId,
    metadata: { resultCode: result.resultCode, accepted, definitiveFailure },
  });
  return true;
}

type CallbackResult = {
  ResultCode?: string | number;
  ResultType?: string | number;
  ResultDesc?: string;
  ConversationID?: string;
  OriginatorConversationID?: string;
  TransactionID?: string;
  ResultParameters?: { ResultParameter?: { Key: string; Value?: unknown }[] };
};

/** Funds go back to the driver only on a definite failure. */
async function releaseReservedFunds(tx: Client, withdrawal: { id: string; kind: string; driverId: string | null; amountMinor: number; reference: string }, reason: string) {
  const postings = withdrawal.kind === "founder"
    ? [
        { account: "payout_clearing" as const, direction: "debit" as const, amountMinor: withdrawal.amountMinor },
        { account: "founder_distributions_payable" as const, direction: "credit" as const, amountMinor: withdrawal.amountMinor },
      ]
    : [
        { account: "driver_reserved" as const, direction: "debit" as const, amountMinor: withdrawal.amountMinor, driverId: withdrawal.driverId },
        { account: "driver_available" as const, direction: "credit" as const, amountMinor: withdrawal.amountMinor, driverId: withdrawal.driverId },
      ];
  await postJournal(tx, {
    sourceKey: `withdrawal_release:${withdrawal.id}`,
    kind: "reversal",
    description: `Release reserved funds for failed withdrawal ${withdrawal.reference}`,
    actorId: "system",
    actorRole: "system",
    withdrawalId: withdrawal.id,
    postings,
  });
  if (withdrawal.kind !== "founder" && withdrawal.driverId) {
    await adjustWallet(tx, withdrawal.driverId, { availableMinor: withdrawal.amountMinor, reservedMinor: -withdrawal.amountMinor });
  }
  await tx.withdrawal.updateMany({
    where: { id: withdrawal.id, status: { in: ["submitted", "processing", "unknown", "reserved", "review_required"] } },
    data: { status: "failed", failureReason: reason, settledAt: new Date() },
  });
  if (withdrawal.kind === "founder") {
    await tx.founderDistribution.updateMany({ where: { withdrawalId: withdrawal.id }, data: { status: "failed", failureReason: reason } });
  }
}

/** Finalize a provider-confirmed payout: release the reservation, record the
 *  money leaving the till, and pay Mireli's withdrawal fee. */
async function completeWithdrawal(tx: Client, withdrawal: { id: string; kind: string; driverId: string | null; amountMinor: number; feeMinor: number; receivedMinor: number; reference: string }, receipt: string | null) {
  if (withdrawal.kind === "founder") {
    // The distribution journal already debited founder_distributions_payable
    // and credited payout_clearing when the payout was created.
    await postJournal(tx, {
      sourceKey: `withdrawal_settle:${withdrawal.id}`,
      kind: "disbursement",
      description: `Founder distribution ${withdrawal.reference} paid`,
      actorId: "system",
      actorRole: "system",
      withdrawalId: withdrawal.id,
      postings: [
        { account: "payout_clearing", direction: "debit", amountMinor: withdrawal.amountMinor },
        { account: "passenger_collections", direction: "credit", amountMinor: withdrawal.receivedMinor },
        ...(withdrawal.feeMinor > 0
          ? [{ account: "mireli_payout_fees_revenue" as const, direction: "credit" as const, amountMinor: withdrawal.feeMinor }]
          : []),
      ],
    });
  } else {
    await postJournal(tx, {
      sourceKey: `withdrawal_settle:${withdrawal.id}`,
      kind: "withdrawal_settlement",
      description: `Withdrawal ${withdrawal.reference} paid`,
      actorId: "system",
      actorRole: "system",
      withdrawalId: withdrawal.id,
      postings: [
        { account: "driver_reserved", driverId: withdrawal.driverId, direction: "debit", amountMinor: withdrawal.amountMinor },
        { account: "payout_clearing", direction: "credit", amountMinor: withdrawal.receivedMinor },
        ...(withdrawal.feeMinor > 0
          ? [{ account: "mireli_payout_fees_revenue" as const, direction: "credit" as const, amountMinor: withdrawal.feeMinor }]
          : []),
      ],
    });
    await postJournal(tx, {
      sourceKey: `withdrawal_disbursement:${withdrawal.id}`,
      kind: "disbursement",
      description: `Funds leave the collection account for ${withdrawal.reference}`,
      actorId: "system",
      actorRole: "system",
      withdrawalId: withdrawal.id,
      postings: [
        { account: "payout_clearing", direction: "debit", amountMinor: withdrawal.receivedMinor },
        { account: "passenger_collections", direction: "credit", amountMinor: withdrawal.receivedMinor },
      ],
    });
    if (withdrawal.driverId) await adjustWallet(tx, withdrawal.driverId, { reservedMinor: -withdrawal.amountMinor });
  }
  await tx.withdrawal.updateMany({
    where: { id: withdrawal.id, status: { in: ["submitted", "processing", "unknown", "review_required"] } },
    data: { status: "succeeded", settledAt: new Date(), failureReason: null },
  });
  if (withdrawal.kind === "founder") {
    await tx.founderDistribution.updateMany({
      where: { withdrawalId: withdrawal.id },
      data: { status: "paid", paidAt: new Date() },
    });
  }
  await tx.auditLog.create({
    data: {
      actorId: "system",
      actorName: "Payout service",
      actorRole: "system",
      action: "money.withdrawal_succeeded",
      entity: "withdrawal",
      entityId: withdrawal.id,
      metadata: JSON.stringify({ receipt, amountMinor: withdrawal.amountMinor, feeMinor: withdrawal.feeMinor }),
    },
  });
}

/** Verified provider result. Duplicates and out-of-order callbacks are safe. */
export async function settleWithdrawalCallback(capability: string, result: CallbackResult, timeout = false) {
  if (!/^[a-f0-9]{64}$/.test(capability)) throw new DriverError(404, "NOT_FOUND", "Payout attempt not found.");
  const attempt = await db.withdrawalAttempt.findUnique({
    where: { callbackHash: createHash("sha256").update(capability).digest("hex") },
    include: { withdrawal: true },
  });
  if (!attempt) throw new DriverError(404, "NOT_FOUND", "Payout attempt not found.");

  if (timeout) {
    await db.$transaction(async (tx) => {
      await tx.withdrawalAttempt.updateMany({
        where: { id: attempt.id, state: { in: ["submitted", "processing"] } },
        data: { state: "unknown" },
      });
      // Reservation is retained: a timeout is not proof of failure.
      await tx.withdrawal.updateMany({
        where: { id: attempt.withdrawalId, status: { in: ["submitted", "processing"] } },
        data: { status: "unknown", failureReason: "Provider timeout. Finance will reconcile before any retry." },
      });
    });
    return { duplicate: false, state: "unknown" };
  }

  if ((attempt.originatorId && result.OriginatorConversationID !== attempt.originatorId) ||
      (attempt.conversationId && result.ConversationID !== attempt.conversationId)) {
    throw new DriverError(400, "RESULT_MISMATCH", "Provider correlation does not match this payout.");
  }
  const code = String(result.ResultCode ?? "");
  if (!/^\d+$/.test(code)) throw new DriverError(400, "INVALID_RESULT", "Provider result code is invalid.");
  if (code === "0" && result.ResultType !== undefined && String(result.ResultType) !== "0") {
    throw new DriverError(400, "RESULT_MISMATCH", "Provider result is not a completed transfer.");
  }
  return finalizeWithdrawal(attempt.id, result);
}

async function finalizeWithdrawal(attemptId: string, result: CallbackResult) {
  const snapshot = await db.withdrawalAttempt.findUnique({ where: { id: attemptId }, include: { withdrawal: true } });
  if (!snapshot) throw new DriverError(404, "NOT_FOUND", "Payout attempt not found.");
  const code = String(result.ResultCode ?? "");
  const success = code === "0";
  const parameters = result.ResultParameters?.ResultParameter ?? [];
  const parameter = (key: string) => parameters.find((entry) => entry.Key === key)?.Value;
  const receipt = typeof result.TransactionID === "string" && result.TransactionID
    ? result.TransactionID
    : typeof parameter("TransactionReceipt") === "string" ? String(parameter("TransactionReceipt")) : "";
  if (success) {
    const expectedKsh = snapshot.withdrawal.receivedMinor / 100;
    const amount = Number(parameter("TransactionAmount"));
    const receiver = String(parameter("ReceiverPartyPublicName") ?? "").replace(/\D/g, "");
    const expected = snapshot.withdrawal.destinationPhone.replace(/\D/g, "");
    if (!/^[A-Z0-9]{8,20}$/.test(receipt) || amount !== expectedKsh || !expected || !receiver.startsWith(expected)) {
      throw new DriverError(400, "RESULT_MISMATCH", "Payout amount, receipt, or recipient could not be verified.");
    }
  }
  const updated = await db.$transaction(async (tx) => {
    const current = await tx.withdrawalAttempt.findUnique({ where: { id: attemptId } });
    if (!current) throw new DriverError(404, "NOT_FOUND", "Payout attempt not found.");
    if (["succeeded", "failed"].includes(current.state)) {
      if (current.resultCode !== code || (success && current.receipt !== receipt)) {
        throw new DriverError(409, "RESULT_CONFLICT", "A different payout result is already recorded. Finance must reconcile this.");
      }
      return false;
    }
    const claimed = await tx.withdrawalAttempt.updateMany({
      where: { id: attemptId, state: { in: [...ACTIVE_ATTEMPT_STATES] } },
      data: {
        state: success ? "succeeded" : "failed",
        resultCode: code,
        receipt: success ? receipt : null,
        conversationId: result.ConversationID ?? current.conversationId,
        originatorId: result.OriginatorConversationID ?? current.originatorId,
      },
    });
    if (claimed.count !== 1) throw new DriverError(409, "RESULT_CONFLICT", "Refresh the payout state before reconciling.");
    if (success) await completeWithdrawal(tx, snapshot.withdrawal, receipt);
    else await releaseReservedFunds(tx, snapshot.withdrawal, result.ResultDesc || "Provider reported the transfer failed.");
    return true;
  });
  return { duplicate: !updated, state: success ? "succeeded" : "failed" };
}

/** Finance resolution of an ambiguous transfer. Only a documented, evidenced
 *  outcome may release or finalize the reservation. */
export async function resolveWithdrawal(withdrawalId: string, body: Record<string, unknown>, actor: { id: string; name: string }) {
  const action = text(body.action, "Action", 4, 20);
  const note = text(body.note, "Review note", 5, 500);
  const withdrawal = await db.withdrawal.findUnique({
    where: { id: withdrawalId },
    include: { attempts: { orderBy: { createdAt: "desc" } } },
  });
  if (!withdrawal) throw new DriverError(404, "NOT_FOUND", "Withdrawal not found.");

  if (action === "submit") {
    if (withdrawal.status !== "reserved" || withdrawal.attempts.length) {
      throw new DriverError(409, "WITHDRAWAL_NOT_READY", "Only a reserved withdrawal without a submission can be sent.");
    }
    await submitWithdrawal(withdrawalId);
    return { ok: true };
  }

  if (action === "reverse") {
    if (withdrawal.status !== "succeeded" || withdrawal.kind !== "driver" || !withdrawal.driverId) {
      throw new DriverError(409, "WITHDRAWAL_NOT_READY", "Only a successful driver withdrawal can be reversed.");
    }
    await db.$transaction(async (tx) => {
      await postJournal(tx, {
        sourceKey: `withdrawal_reverse:${withdrawal.id}`,
        kind: "reversal",
        description: `Provider reversed withdrawal ${withdrawal.reference}`,
        actorId: actor.id,
        actorRole: "admin",
        withdrawalId: withdrawal.id,
        postings: [
          { account: "passenger_collections", direction: "debit", amountMinor: withdrawal.receivedMinor },
          ...(withdrawal.feeMinor > 0
            ? [{ account: "mireli_payout_fees_revenue" as const, direction: "debit" as const, amountMinor: withdrawal.feeMinor }]
            : []),
          { account: "driver_available", driverId: withdrawal.driverId, direction: "credit", amountMinor: withdrawal.amountMinor },
        ],
      });
      await adjustWallet(tx, withdrawal.driverId!, { availableMinor: withdrawal.amountMinor });
      const updated = await tx.withdrawal.updateMany({
        where: { id: withdrawal.id, status: "succeeded" },
        data: { status: "reversed", reversedAt: new Date(), reviewNote: note },
      });
      if (updated.count !== 1) throw new DriverError(409, "WITHDRAWAL_CHANGED", "Refresh the withdrawal before reversing it.");
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorName: actor.name,
          actorRole: "finance",
          action: "money.withdrawal_reversed",
          entity: "withdrawal",
          entityId: withdrawal.id,
          metadata: JSON.stringify({ note }),
        },
      });
    });
    return { ok: true };
  }

  if (action !== "succeeded" && action !== "failed") {
    throw new DriverError(400, "INVALID_ACTION", "Choose succeeded, failed, submit or reverse.");
  }
  if (!["unknown", "review_required", "processing"].includes(withdrawal.status)) {
    throw new DriverError(409, "WITHDRAWAL_NOT_READY", "Only an unresolved withdrawal can be reconciled.");
  }
  const attempt = withdrawal.attempts.find((row) => ACTIVE_ATTEMPT_STATES.includes(row.state as typeof ACTIVE_ATTEMPT_STATES[number])) ?? withdrawal.attempts[0];
  if (!attempt) throw new DriverError(409, "WITHDRAWAL_NOT_READY", "This withdrawal has no provider submission to reconcile.");
  const receipt = action === "succeeded" ? text(body.receipt, "M-Pesa receipt", 8, 20).toUpperCase() : "";
  if (action === "succeeded" && !/^[A-Z0-9]{8,20}$/.test(receipt)) {
    throw new DriverError(400, "INVALID_RECEIPT", "Enter the M-Pesa receipt from the provider statement.");
  }
  await db.$transaction(async (tx) => {
    const claimed = await tx.withdrawalAttempt.updateMany({
      where: { id: attempt.id, state: { in: [...ACTIVE_ATTEMPT_STATES] } },
      data: {
        state: action === "succeeded" ? "succeeded" : "failed",
        receipt: action === "succeeded" ? receipt : null,
        resultCode: action === "succeeded" ? "0" : "review_failed",
      },
    });
    if (claimed.count !== 1) throw new DriverError(409, "RESULT_CONFLICT", "This withdrawal was already reconciled.");
    if (action === "succeeded") await completeWithdrawal(tx, withdrawal, receipt);
    else await releaseReservedFunds(tx, withdrawal, note);
    await tx.withdrawal.updateMany({ where: { id: withdrawal.id }, data: { reviewNote: note } });
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actorName: actor.name,
        actorRole: "finance",
        action: `money.withdrawal_reconciled_${action}`,
        entity: "withdrawal",
        entityId: withdrawal.id,
        metadata: JSON.stringify({ note, receipt: receipt || null }),
      },
    });
  });
  return { ok: true };
}

/** Admin listing with the exceptions that need a human first. */
export async function listWithdrawals(params: { status?: string | null; driverId?: string | null; take?: number }) {
  return db.withdrawal.findMany({
    where: {
      ...(params.status ? { status: params.status } : {}),
      ...(params.driverId ? { driverId: params.driverId } : {}),
    },
    orderBy: [{ requestedAt: "desc" }],
    take: Math.min(200, params.take ?? 100),
    select: {
      id: true,
      reference: true,
      kind: true,
      driverId: true,
      amountMinor: true,
      feeMinor: true,
      receivedMinor: true,
      status: true,
      destinationPhone: true,
      requestedAt: true,
      submittedAt: true,
      settledAt: true,
      failureReason: true,
      reviewNote: true,
      driver: { select: { name: true, plate: true } },
      attempts: { select: { state: true, resultCode: true, receipt: true, conversationId: true }, orderBy: { createdAt: "desc" as const } },
    },
  });
}

/** The driver's own withdrawal history. */
export async function driverWithdrawals(driverId: string, url: URL) {
  const limit = 20;
  const cursor = url.searchParams.get("cursor");
  if (cursor) {
    const owned = await db.withdrawal.findFirst({ where: { id: cursor, driverId }, select: { id: true } });
    if (!owned) throw new DriverError(400, "INVALID_CURSOR", "Withdrawal cursor is invalid.");
  }
  const rows = await db.withdrawal.findMany({
    where: { driverId, ...(cursor ? { id: { not: cursor } } : {}) },
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    take: limit + 1,
    include: { attempts: { orderBy: { createdAt: "desc" }, take: 1, select: { receipt: true, conversationId: true } } },
  });
  const page = rows.slice(0, limit);
  return {
    currency: "KES" as const,
    unit: "minor" as const,
    withdrawals: await Promise.all(page.map((row) => withdrawalDto(row, row.attempts[0]))),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
    serverTime: new Date().toISOString(),
  };
}

export async function driverWithdrawal(driverId: string, withdrawalId: string) {
  const row = await db.withdrawal.findFirst({ where: { id: withdrawalId, driverId } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Withdrawal not found.");
  return { currency: "KES" as const, unit: "minor" as const, withdrawal: await withdrawalDto(row) };
}

export { integer };
