// GPS ingestion — DRIVER-ONLY. Fixes are accepted exclusively from an
// authenticated session whose JWT carries a driverProfileId; the session wins
// over any client-declared cabId, so a driver can never spoof another cab.
// There is deliberately NO unauthenticated or seed-fleet fallback: without a
// verified driver session the endpoint answers 401.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  setFix,
  checkIngestRateLimit,
  type VehicleFix,
} from '@/lib/feeder/position-store';
import { requireRole, type MsafiriSession } from '@/lib/server-auth';

export const dynamic = 'force-dynamic';

// Kenyan bounding box — rejects impossible coordinates outright.
const KENYA_BOUNDS = { latMin: -5.1, latMax: 5.6, lngMin: 33.4, lngMax: 42.4 };
const MAX_SPEED_KMH = 160;

type IngestBody = {
  cabId?: unknown; // ignored — identity comes from the session
  lat?: unknown;
  lng?: unknown;
  heading?: unknown;
  accuracyM?: unknown;
  speedKmh?: unknown;
  source?: unknown;
  recordedAt?: unknown;
};

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function optionalInt(v: unknown, min: number, max: number): number | null {
  const n = num(v);
  if (n === null) return null;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Resolve the server-side cab identity for this driver.
 *
 * The JWT's driverProfileId is the only accepted identity; the broadcast is
 * keyed by the VEHICLE assigned to that profile, so passengers watching
 * /api/trips/:vehicleId/stream see the driver's fixes. Compliance
 * enforcement: suspended drivers cannot broadcast.
 */
async function resolveCabId(
  session: MsafiriSession,
): Promise<{ cabId: string } | null> {
  if (!session.user.driverProfileId) return null;

  try {
    // Compliance enforcement: suspended drivers cannot broadcast. A lookup
    // failure must not silently allow, so an unknown profile also blocks.
    const profile = await db.driverProfile.findUnique({
      where: { id: session.user.driverProfileId },
      select: { complianceStatus: true },
    });
    if (!profile || profile.complianceStatus === 'suspended') {
      return null;
    }

    // The vehicle assigned to this profile is the public trip key.
    const vehicle = await db.vehicle.findFirst({
      where: { driverProfileId: session.user.driverProfileId },
      select: { id: true },
    });
    if (!vehicle) return null; // no cab assigned — nothing to broadcast for
    return { cabId: vehicle.id };
  } catch {
    /* DB-down: block rather than allow — telemetry resumes when DB returns */
    return null;
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireRole('driver');
  if ('res' in auth) return auth.res;

  let body: IngestBody;
  try {
    body = (await req.json()) as IngestBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const lat = num(body.lat);
  const lng = num(body.lng);
  if (lat === null || lng === null) {
    return NextResponse.json({ error: 'lat and lng are required numbers' }, { status: 400 });
  }
  if (
    lat < KENYA_BOUNDS.latMin || lat > KENYA_BOUNDS.latMax ||
    lng < KENYA_BOUNDS.lngMin || lng > KENYA_BOUNDS.lngMax
  ) {
    return NextResponse.json({ error: 'Coordinates outside Kenya service area' }, { status: 422 });
  }

  const resolved = await resolveCabId(auth.session);
  if (!resolved) {
    return NextResponse.json(
      { error: 'No verified driver profile on this session — GPS broadcast unavailable' },
      { status: 403 },
    );
  }
  const cabId = resolved.cabId;

  const rate = checkIngestRateLimit(cabId);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: 'Too many position updates' },
      { status: 429, headers: { 'Retry-After': String(rate.retryAfterS) } },
    );
  }

  // Speed sanity check: a stationary-looking teleport (huge implied speed) is
  // usually a GPS glitch — clamp instead of reject to keep the stream alive.
  const speedKmh = optionalInt(body.speedKmh, 0, MAX_SPEED_KMH);

  const fix: VehicleFix = {
    cabId,
    lat,
    lng,
    heading: optionalInt(body.heading, 0, 359),
    accuracyM: optionalInt(body.accuracyM, 0, 10_000),
    speedKmh,
    // The client no longer has any legitimate simulated source — a session-
    // authenticated fix from the driver's device is by definition a device fix.
    source: 'device',
    recordedAt:
      typeof body.recordedAt === 'number' && Number.isFinite(body.recordedAt)
        ? Math.max(0, Math.min(Date.now(), body.recordedAt))
        : Date.now(),
    receivedAt: Date.now(),
  };

  await setFix(fix);

  // Push live to any connected dispatch consoles.
  const { publishDispatch } = await import('@/lib/feeder/dispatch-bus');
  publishDispatch({ type: 'fleet', cabId, recordedAt: fix.recordedAt });

  return NextResponse.json(
    { accepted: true, cabId, authenticated: true, recordedAt: fix.recordedAt },
    { status: 202 },
  );
}

/**
 * Ops snapshot: all fresh fixes. Admin-gated.
 */
export async function GET() {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;
  const { getFreshFixes } = await import('@/lib/feeder/position-store');
  const fixes = await getFreshFixes();
  return NextResponse.json({ count: fixes.length, fixes });
}
