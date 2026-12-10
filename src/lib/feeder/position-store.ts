// Server-only live position store for msafiri driver telemetry.
//
// Ingestion:  driver device → POST /api/drivers/location → setFix()
// Broadcast:  SSE /api/trips/:id/stream → getFreshFix() every tick
//
// Storage backend:
//   - In-memory Map (default, per server instance)
//   - Upstash Redis REST (auto-enabled when UPSTASH_REDIS_REST_URL +
//     UPSTASH_REDIS_REST_TOKEN are set) so multiple app instances share fixes.
//
// Fixes are EPHEMERAL (TTL ~90s ≈ 6–9 missed pings). A driver who stops
// pinging simply goes stale — no history is kept. Trip replay / PostGIS
// telemetry history is a separate future concern.
//
// NOTE: server-only module. Never import from client components — it reads
// process.env secrets and is meaningless in the browser.

import { haversineKm } from './gps';

export type GpsFixSource = 'device' | 'simulation';

/** A single position report accepted from a driver's device (or the dev simulator). */
export type VehicleFix = {
  cabId: string;
  lat: number;
  lng: number;
  heading: number | null;     // 0..359 degrees, null when unknown
  accuracyM: number | null;   // device-reported horizontal accuracy
  speedKmh: number | null;    // null when the device did not report speed
  source: GpsFixSource;
  recordedAt: number;         // epoch ms — when the device captured the fix
  receivedAt: number;         // epoch ms — when the server accepted it
};

/** Geometry of the corridor a cab is currently driving. */
export type RouteContext = {
  origin: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  travelMin: number;          // typical stage ↔ terminus travel time
};

/** Server-computed values derived from a fix + corridor (never stored). */
export type FixEnrichment = {
  routeProgress: number;      // 0..1 projection onto the stage↔terminus segment
  distanceKm: number;         // remaining distance along the corridor
  etaMin: number;             // estimated minutes to corridor destination
};

export type FixStaleness = {
  isFresh: boolean;
  ageMs: number;
  lastFixAt: number | null;
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Enrichment math (pure)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

/**
 * Project a fix onto the straight stage↔terminus corridor and derive ETA.
 * Road-snapping via OSRM can replace the straight-line projection later;
 * the interface (progress + remaining distance + ETA) stays identical.
 */
export function enrichFix(fix: VehicleFix, ctx: RouteContext): FixEnrichment {
  const dx = ctx.destination.lat - ctx.origin.lat;
  const dy = ctx.destination.lng - ctx.origin.lng;
  const denom = dx * dx + dy * dy;

  let progress = 0;
  if (denom > 0) {
    const t = ((fix.lat - ctx.origin.lat) * dx + (fix.lng - ctx.origin.lng) * dy) / denom;
    progress = Math.max(0, Math.min(1, t));
  }

  const totalKm = haversineKm(ctx.origin.lat, ctx.origin.lng, ctx.destination.lat, ctx.destination.lng);
  const remainingAlongKm = (1 - progress) * totalKm;

  return {
    routeProgress: Math.round(progress * 1000) / 1000,
    distanceKm: Math.round(remainingAlongKm * 10) / 10,
    etaMin: Math.max(1, Math.round(ctx.travelMin * (1 - progress))),
  };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Storage — in-memory (always active as fallback) + optional Upstash Redis
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

export const FIX_TTL_S = 90;

const INDEX_KEY = 'msafiri:gps:index';
const keyFor = (cabId: string) => `msafiri:gps:fix:${cabId}`;

const memory = new Map<string, { fix: VehicleFix; expiresAt: number }>();
const memoryIndex = new Set<string>();

const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const useRedis = Boolean(UPSTASH_URL && UPSTASH_TOKEN);

function pruneMemory(now: number): void {
  for (const [key, entry] of memory) {
    if (entry.expiresAt <= now) {
      memory.delete(key);
      memoryIndex.delete(entry.fix.cabId);
    }
  }
}

/** Run one or more Upstash REST commands as a pipeline. Returns [] on failure. */
async function upstashPipeline(commands: (string | number)[][]): Promise<unknown[]> {
  if (!useRedis) return [];
  try {
    const res = await fetch(UPSTASH_URL!, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      // Telemetry writes must never block ingestion on slow networks
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

/** Persist the latest fix for a cab, overwriting any previous one. */
export async function setFix(fix: VehicleFix): Promise<void> {
  const now = Date.now();
  const expiresAt = now + FIX_TTL_S * 1000;

  // Memory is always the immediate fallback so ingestion never hard-fails
  memory.set(keyFor(fix.cabId), { fix, expiresAt });
  memoryIndex.add(fix.cabId);
  pruneMemory(now);

  if (useRedis) {
    await upstashPipeline([
      ['SET', keyFor(fix.cabId), JSON.stringify(fix), 'EX', FIX_TTL_S],
      ['SADD', INDEX_KEY, fix.cabId],
      ['EXPIRE', INDEX_KEY, 3600],
    ]);
  }
}

async function readFixRaw(cabId: string): Promise<VehicleFix | null> {
  const now = Date.now();

  if (useRedis) {
    const results = await upstashPipeline([['GET', keyFor(cabId)]]);
    const raw = results[0];
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) as VehicleFix;
      } catch {
        /* fall through to memory */
      }
    }
  }

  const entry = memory.get(keyFor(cabId));
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    memory.delete(keyFor(cabId));
    memoryIndex.delete(cabId);
    return null;
  }
  return entry.fix;
}

/** Latest fix for a cab, or null. Freshness is the caller's decision. */
export async function getFix(cabId: string): Promise<VehicleFix | null> {
  return readFixRaw(cabId);
}

/** Latest fix for a cab if it is still fresh (received within the TTL). */
export async function getFreshFix(cabId: string, now = Date.now()): Promise<VehicleFix | null> {
  const fix = await readFixRaw(cabId);
  if (!fix) return null;
  return now - fix.receivedAt <= FIX_TTL_S * 1000 ? fix : null;
}

/** All known cab ids that have reported at least once recently. */
export async function getKnownCabIds(): Promise<string[]> {
  if (useRedis) {
    const results = await upstashPipeline([['SMEMBERS', INDEX_KEY]]);
    const members = results[0];
    if (Array.isArray(members)) return members.map(String);
  }
  pruneMemory(Date.now());
  return Array.from(memoryIndex);
}

/** All fixes received within the TTL (ops polling / dispatch room feed). */
export async function getFreshFixes(now = Date.now()): Promise<VehicleFix[]> {
  const ids = await getKnownCabIds();
  if (ids.length === 0) return [];
  const fixes = await Promise.all(ids.map(id => getFreshFix(id, now)));
  return fixes.filter((f): f is VehicleFix => f !== null);
}

export function getStaleness(fix: VehicleFix | null, now = Date.now()): FixStaleness {
  if (!fix) return { isFresh: false, ageMs: 0, lastFixAt: null };
  const ageMs = Math.max(0, now - fix.receivedAt);
  return { isFresh: ageMs <= FIX_TTL_S * 1000, ageMs, lastFixAt: fix.receivedAt };
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// Ingestion rate limiting — per cabId sliding window (in-memory, per instance)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const RATE_WINDOW_MS = 10_000;
const RATE_MAX_PER_WINDOW = 4;   // device pings ~10–15s, dev sim ~3s
const rateHits = new Map<string, number[]>();

export function checkIngestRateLimit(key: string, now = Date.now()): { allowed: boolean; retryAfterS: number } {
  const recent = (rateHits.get(key) ?? []).filter(ts => now - ts < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_PER_WINDOW) {
    const oldest = recent[0];
    rateHits.set(key, recent);
    return { allowed: false, retryAfterS: Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000)) };
  }
  recent.push(now);
  rateHits.set(key, recent);

  // Lazy prune of other keys to bound memory
  if (rateHits.size > 5000) {
    for (const [k, timestamps] of rateHits) {
      if (timestamps.every(ts => now - ts >= RATE_WINDOW_MS)) rateHits.delete(k);
    }
  }
  return { allowed: true, retryAfterS: 0 };
}
