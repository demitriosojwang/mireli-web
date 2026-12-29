/**
 * Pure founder distribution policy rules.
 *
 * - Exactly two founders: Mohammed and Demitrios, each 5000 bps (50%).
 * - Retention policy is basis points of eligible profit retained by the company.
 * - Every calculation uses whole shillings and integer arithmetic. Any
 *   indivisible remainder is retained by the company, never given to one founder.
 */
import { nairobiDate } from "@/lib/nairobi-time";

export type FounderKey = "mohammed" | "demitrios";

export type FounderShare = {
  key: FounderKey;
  name: string;
  shareBps: number;
};

export const FOUNDER_DEFINITIONS: readonly FounderShare[] = Object.freeze([
  Object.freeze({ key: "mohammed", name: "Mohammed", shareBps: 5000 }),
  Object.freeze({ key: "demitrios", name: "Demitrios", shareBps: 5000 }),
]);

export const FOUNDER_KEYS: readonly FounderKey[] = ["mohammed", "demitrios"];
export const DEFAULT_RETENTION_BPS = 3000; // 30% retained, 70% distributable
export const DEFAULT_DISBURSEMENT_DAY = 5;
export const RECONCILIATION_LAST_DAY = 3;
export const APPROVAL_DAY = 4;

const HUNDRED = BigInt(100);
const TEN_THOUSAND = BigInt(10_000);
const TWO = BigInt(2);
const MAX_PROFIT_MINOR = 1_000_000_000_000; // KSh 10 billion, safely inside JS integers

export function isFounderKey(value: unknown): value is FounderKey {
  return value === "mohammed" || value === "demitrios";
}

export function founderName(key: FounderKey): string {
  return key === "mohammed" ? "Mohammed" : "Demitrios";
}

/**
 * Validate a founder split. Only the fixed 50/50 Mohammed/Demitrios split is
 * accepted; any other names, keys or percentages are rejected.
 */
export function validateFounderShares(input: unknown): FounderShare[] {
  let parsed: unknown = input;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      throw new RangeError("Founder shares must be valid JSON.");
    }
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) {
    throw new RangeError("There must be exactly two founders, Mohammed and Demitrios.");
  }
  const seen = new Set<string>();
  for (const row of parsed) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new RangeError("Each founder share needs a key and basis points.");
    }
    const record = row as Record<string, unknown>;
    if (!isFounderKey(record.key) || seen.has(record.key)) {
      throw new RangeError("Founder keys must be exactly mohammed and demitrios.");
    }
    if (record.shareBps !== 5000) {
      throw new RangeError("Each founder must hold exactly 50% (5000 basis points).");
    }
    if (record.name !== undefined && record.name !== founderName(record.key)) {
      throw new RangeError("Founder names must be Mohammed and Demitrios.");
    }
    seen.add(record.key);
  }
  if (seen.size !== 2) throw new RangeError("Founder keys must be exactly mohammed and demitrios.");
  return FOUNDER_DEFINITIONS.map((definition) => ({ ...definition }));
}

export function parseFounderSharesJson(json: string | null | undefined): FounderShare[] {
  if (!json) return [];
  try {
    return validateFounderShares(json);
  } catch {
    return [];
  }
}

export function validateRetentionBps(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new RangeError("Retention must be whole basis points between 0% and 100%.");
  }
  return value;
}

export function validateDisbursementDay(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 28) {
    throw new RangeError("Disbursement day must be a whole day between 1 and 28.");
  }
  return value;
}

export type FounderAllocation = {
  /** Eligible profit after all deductions, floored to whole shillings. */
  eligibleProfitMinor: number;
  retentionBps: number;
  /** Company retention, including any indivisible rounding remainder. */
  retainedMinor: number;
  /** Total approved for the two founders (70% under the proposed policy). */
  distributableMinor: number;
  perFounderMinor: number;
  roundingRemainderMinor: number;
  shares: (FounderShare & { amountMinor: number })[];
};

/**
 * Split eligible profit into company retention and the two 50/50 entitlements.
 * Example: KSh 230,000 eligible with 30% retention → KSh 69,000 retained,
 * KSh 161,000 distributable, KSh 80,500 to each founder.
 */
export function computeFounderAllocation(
  eligibleProfitMinorInput: number,
  retentionBpsInput: number = DEFAULT_RETENTION_BPS,
): FounderAllocation {
  if (typeof eligibleProfitMinorInput !== "number" || !Number.isSafeInteger(eligibleProfitMinorInput) ||
      eligibleProfitMinorInput < 0 || eligibleProfitMinorInput > MAX_PROFIT_MINOR) {
    throw new RangeError("Eligible profit is invalid.");
  }
  let retentionBps: number;
  try {
    retentionBps = validateRetentionBps(retentionBpsInput);
  } catch (error) {
    throw new RangeError(error instanceof Error ? error.message : "Retention policy is invalid.");
  }
  const eligible = BigInt(eligibleProfitMinorInput);
  const eligibleKsh = eligible / HUNDRED; // floor to whole shillings
  const eligibleWholeMinor = eligibleKsh * HUNDRED;
  const retainedKsh = (eligibleKsh * BigInt(retentionBps)) / TEN_THOUSAND;
  const poolKsh = eligibleKsh - retainedKsh;
  const perFounderKsh = poolKsh / TWO;
  const remainderKsh = poolKsh - perFounderKsh * TWO;
  const retainedFinalKsh = retainedKsh + remainderKsh;
  const perFounderMinor = Number(perFounderKsh * HUNDRED);
  return {
    eligibleProfitMinor: Number(eligibleWholeMinor),
    retentionBps,
    retainedMinor: Number(retainedFinalKsh * HUNDRED),
    distributableMinor: perFounderMinor * 2,
    perFounderMinor,
    roundingRemainderMinor: Number(remainderKsh * HUNDRED),
    shares: FOUNDER_DEFINITIONS.map((share) => ({ ...share, amountMinor: perFounderMinor })),
  };
}

export type MonthlySchedulePhase = "reconciliation" | "approval" | "waiting_disbursement" | "disbursement";

/** Proposed schedule in Africa/Nairobi: close at month-end, reconcile days 1-3, approve day 4, pay day 5. */
export function monthlySchedulePhase(now: Date = new Date(), disbursementDay: number = DEFAULT_DISBURSEMENT_DAY) {
  const day = Number(nairobiDate(now).slice(8, 10));
  let phase: MonthlySchedulePhase;
  if (day <= RECONCILIATION_LAST_DAY) phase = "reconciliation";
  else if (day < disbursementDay) phase = "approval";
  else phase = "disbursement";
  return {
    dayOfMonth: day,
    phase,
    reconciliationDays: `${RECONCILIATION_LAST_DAY}`,
    approvalDay: APPROVAL_DAY,
    disbursementDay,
    nextPeriodLabel: "previous calendar month",
  };
}
