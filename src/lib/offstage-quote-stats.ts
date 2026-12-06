/**
 * Off-stage (desired-location) quote funnel, derived from audit events:
 *
 *   offstage.quote_failed → the passenger asked for an address and got none
 *   offstage.quote_ok     → a price came back (possibly degraded to the stage fare)
 *   booking.create        → the quoted token became a held booking
 *
 * The audit log is append-only and already carries the error code, the degrades
 * and the quote mode, so this view needs no new write path.
 */

export type OffstageFailureCode = { code: string; count: number; share: number };

export type OffstageQuoteFunnel = {
  windowDays: number;
  since: string;
  generatedAt: string;
  quotes: {
    attempted: number;
    ok: number;
    failed: number;
    /** Quotes that fell back to the plain stage fare (routing unavailable). */
    degraded: number;
    /** 0–1 fractions so the UI can pick its own formatting. */
    failureShare: number;
    degradedShareOfOk: number;
  };
  failuresByCode: OffstageFailureCode[];
  conversions: {
    bookings: number;
    /** Bookings created from a degraded (stage-fare) quote. */
    degradedBookings: number;
    conversionShare: number;
  };
};

function share(part: number, whole: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return 0;
  return Math.round((part / whole) * 1000) / 1000;
}

function safeCount(value: unknown): number {
  const numeric = typeof value === "bigint" ? Number(value) : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

export function summarizeOffstageQuotes(input: {
  windowDays: number;
  since: Date;
  generatedAt?: Date;
  ok: number;
  failed: number;
  degraded: number;
  conversions: number;
  degradedConversions: number;
  failuresByCode: { code: string | null; count: unknown }[];
}): OffstageQuoteFunnel {
  const ok = safeCount(input.ok);
  const failed = safeCount(input.failed);
  const degraded = Math.min(safeCount(input.degraded), ok);
  const conversions = safeCount(input.conversions);
  const attempted = ok + failed;

  const byCode = input.failuresByCode
    .map((row) => ({
      code: typeof row.code === "string" && row.code.trim() ? row.code.trim() : "UNKNOWN",
      count: safeCount(row.count),
    }))
    .filter((row) => row.count > 0)
    // Biggest source of lost quotes first; the tie-break keeps the order stable.
    .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
    .map((row) => ({ ...row, share: share(row.count, failed) }));

  return {
    windowDays: input.windowDays,
    since: input.since.toISOString(),
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    quotes: {
      attempted,
      ok,
      failed,
      degraded,
      failureShare: share(failed, attempted),
      degradedShareOfOk: share(degraded, ok),
    },
    failuresByCode: byCode,
    conversions: {
      bookings: conversions,
      degradedBookings: Math.min(safeCount(input.degradedConversions), conversions),
      // Conversions are measured against quotes that produced a price.
      conversionShare: share(conversions, ok),
    },
  };
}
