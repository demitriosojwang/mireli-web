/**
 * Money helpers for the driver finance system.
 *
 * Every financial amount that crosses a ledger boundary is an integer number
 * of minor units (KSh × 100). Floating-point arithmetic never touches a
 * balance: a percentage split is rounded once and the remainder is assigned
 * explicitly, so the parts always add back to the total.
 */
import { DriverError } from "@/lib/driver/errors";
import { nairobiDate } from "@/lib/nairobi-time";

export const CURRENCY = "KES";
export const MINOR_PER_KSH = 100;
/** A sanity bound (KSh 1,000,000,000) that also keeps every sum safe. */
export const MAX_MINOR = 100_000_000_000;

/** Convert a whole-shilling value from a legacy column (KSh) to minor units. */
export function kesToMinor(ksh: number, name = "Amount"): number {
  if (!Number.isSafeInteger(ksh) || ksh < 0 || ksh > MAX_MINOR / MINOR_PER_KSH) {
    throw new DriverError(400, "INVALID_AMOUNT", `${name} is invalid.`);
  }
  return ksh * MINOR_PER_KSH;
}

export function assertMinor(value: unknown, name: string, min = 0, max = MAX_MINOR): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new DriverError(400, "INVALID_AMOUNT", `${name} is invalid.`);
  }
  return value;
}

/** "KSh 1,234.56" — whole shillings drop the decimals, like the driver app. */
export function formatMinor(minor: number): string {
  const abs = Math.abs(minor);
  const whole = Math.trunc(abs / MINOR_PER_KSH);
  const cents = abs % MINOR_PER_KSH;
  return `${minor < 0 ? "-" : ""}KSh ${whole.toLocaleString("en-KE")}${
    cents ? `.${String(cents).padStart(2, "0")}` : ""
  }`;
}

/**
 * Split a total by basis points with the largest-remainder method.
 * The shares must total exactly 10,000 bps and the result always adds back
 * to the total — no shilling is created or lost by rounding.
 */
export function splitByBps(
  totalMinor: number,
  shares: { name: string; shareBps: number }[],
): { name: string; shareBps: number; amountMinor: number }[] {
  assertMinor(totalMinor, "Distribution total");
  if (!shares.length) throw new DriverError(409, "DISTRIBUTION_POLICY_REQUIRED", "No founder shares are configured.");
  if (shares.some((share) => !Number.isInteger(share.shareBps) || share.shareBps < 0 || share.shareBps > 10000)) {
    throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "Founder shares must be whole basis points.");
  }
  if (shares.reduce((sum, share) => sum + share.shareBps, 0) !== 10000) {
    throw new DriverError(409, "DISTRIBUTION_POLICY_INVALID", "Founder shares must total 100%.");
  }
  const exact = shares.map((share) => ({ ...share, exact: (totalMinor * share.shareBps) / 10000 }));
  const parts = exact.map((share) => ({ ...share, amountMinor: Math.floor(share.exact), fraction: share.exact - Math.floor(share.exact) }));
  let remainder = totalMinor - parts.reduce((sum, part) => sum + part.amountMinor, 0);
  for (const part of [...parts].sort((a, b) => b.fraction - a.fraction || b.shareBps - a.shareBps || a.name.localeCompare(b.name))) {
    if (remainder <= 0) break;
    part.amountMinor += 1;
    remainder--;
  }
  return parts.map(({ name, shareBps, amountMinor }) => ({ name, shareBps, amountMinor }));
}

/** The Kenya calendar month of an instant, e.g. "2026-12". */
export function nairobiPeriod(date: Date = new Date()): string {
  return nairobiDate(date).slice(0, 7);
}

/** Start (inclusive) and end (exclusive) of a Nairobi calendar month. */
export function nairobiMonthRange(period: string): { start: Date; end: Date; next: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new DriverError(400, "INVALID_PERIOD", "Statement period is invalid.");
  const [year, month] = period.split("-").map(Number);
  const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
  return {
    start: new Date(`${period}-01T00:00:00+03:00`),
    end: new Date(`${next}-01T00:00:00+03:00`),
    next,
  };
}

/** The last completed Nairobi calendar month. */
export function previousNairobiPeriod(now: Date = new Date()): string {
  const current = nairobiPeriod(now);
  const [year, month] = current.split("-").map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}
