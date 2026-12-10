// Kenya Railways train status source adapter.
//
// Reality check (verified 2026-09): Kenya Railways publishes timetables as
// PDFs and sells tickets via METickets, but there is NO public real-time
// delay/status API for the Madaraka Express. To stay honest rather than
// fabricate a scraping contract against a page that may change, this module
// defines three explicit modes:
//
//   live  — MSAFIRI_KRC_STATUS_URL is set: poll a JSON endpoint (e.g. a
//           contracted data feed or an internally-maintained scraper) whose
//           items map train codes to { delayMinutes?, status? }. Response
//           shape is validated; anything malformed fails the poll loudly.
//   sim   — MSAFIRI_TRAIN_STATUS_MODE=sim: deterministic-ish simulation for
//           development — wakes on ~10% of polls, +20..35 min, only for
//           trains departing today. Clearly flagged in results/audits.
//   off   — default: no source configured; the cron is a no-op that reports
//           `source: off`. Deployments without a feed simply do nothing.
//
// Normalization contract (the adapter's ONLY job): return one entry per train
// code with a bounded delay and a canonical status.

export type TrainStatusMode = 'live' | 'sim' | 'off';

export type TrainStatusReport = {
  /** Train code as scheduled, e.g. 'Express', 'Night Train', 'Inter-County'. */
  code: string;
  /** Time of day 'HH:MM' (24h) that identifies the specific service. */
  time: string;
  delayMinutes: number | null; // null = unchanged / unknown
  status: 'on_time' | 'delayed' | 'cancelled' | null;
  /** Where this report came from — recorded in the audit trail. */
  sourceDetail: string;
};

export function getStatusMode(): TrainStatusMode {
  const mode = (process.env.MSAFIRI_TRAIN_STATUS_MODE ?? '').toLowerCase();
  if (mode === 'live' && process.env.MSAFIRI_KRC_STATUS_URL) return 'live';
  if (mode === 'sim') return 'sim';
  return 'off';
}

type RawStatusItem = {
  code?: unknown;
  time?: unknown;
  delayMinutes?: unknown;
  status?: unknown;
};

/**
 * Fetch and normalize the live feed. Throws on HTTP/shape failure so the
 * caller can audit the failed poll — never silently reports "on time".
 */
export async function fetchLiveStatuses(feedUrl: string): Promise<TrainStatusReport[]> {
  const res = await fetch(feedUrl, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`KRC status feed responded ${res.status}`);
  }

  const body: unknown = await res.json();
  const items: unknown = Array.isArray((body as { trains?: unknown }).trains)
    ? (body as { trains: unknown[] }).trains
    : body;
  if (!Array.isArray(items)) {
    throw new Error('KRC status feed shape invalid: expected an array or {trains: [...]}');
  }

  return (items as RawStatusItem[])
    .map(item => normalizeItem(item, feedUrl))
    .filter((r): r is TrainStatusReport => r !== null);
}

function normalizeItem(item: RawStatusItem, sourceDetail: string): TrainStatusReport | null {
  if (typeof item.code !== 'string' || typeof item.time !== 'string') return null;
  // Strict HH:MM (00-23 hours, 00-59 minutes) — a loose \d{2}:\d{2} would let
  // '25:99' through and corrupt departure-window math downstream.
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) return null;

  const delayMinutes =
    Number.isFinite(Number(item.delayMinutes)) && Number(item.delayMinutes) >= 0
      ? Math.min(600, Math.round(Number(item.delayMinutes)))
      : null;

  const status =
    item.status === 'on_time' || item.status === 'delayed' || item.status === 'cancelled'
      ? item.status
      : null;

  if (delayMinutes === null && status === null) return null;

  return { code: item.code, time: item.time, delayMinutes, status, sourceDetail };
}

/**
 * Development simulation: rather than random flailing, produce a small,
 * explainable scenario — at most one affected train per poll, today's
 * departures/arrivals only, delay 20–35 min. Flagged as simulated everywhere.
 */
export function buildSimulatedStatuses(
  trains: Array<{ code: string; time: string; direction: string }>,
  now = new Date(),
): TrainStatusReport[] {
  // Dev escape hatch: MSAFIRI_TRAIN_STATUS_SIM_FORCE=1 fires on every poll so
  // the full diff→SMS→dedup path can be exercised on demand. Without it the
  // sim fires on a deterministic slice of polls (minute ≡ 7 mod 10) so most
  // runs stay quiet.
  const forced = process.env.MSAFIRI_TRAIN_STATUS_SIM_FORCE === '1';
  if (!forced && now.getUTCMinutes() % 10 !== 7) return [];

  const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const nowHHMM = hhmm(now);
  const candidates = trains.filter(t => t.time >= nowHHMM); // upcoming services only
  if (candidates.length === 0) return [];

  const pick = candidates[now.getUTCMinutes() % candidates.length];
  const delay = 20 + (now.getUTCMinutes() % 16); // 20..35

  return [
    {
      code: pick.code,
      time: pick.time,
      delayMinutes: delay,
      status: 'delayed',
      sourceDetail: 'simulated (MSAFIRI_TRAIN_STATUS_MODE=sim)',
    },
  ];
}
