// SSE live trip stream — broadcasts REAL driver positions.
//
// Data flow:
//   driver device POSTs GPS fixes → /api/drivers/location → position store
//   passenger/driver clients  ← GET /api/trips/:id/stream (this file)
//
// The previous implementation interpolated a simulated position on a timer.
// That is gone: when a fresh fix exists we enrich and broadcast it; when the
// fix is stale (driver stopped pinging) we emit an idle heartbeat with no
// position — the client keeps its last known position and a "reconnecting"
// state instead of being fed fiction.
//
// Access is session-gated: passengers may watch only cabs they hold a booking
// on, drivers only their own cab, admins any. There is no anonymous or
// seed-identity path.

import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { STAGES, TERMINUS_GPS } from '@/lib/feeder/reference';
import {
  getFreshFix,
  enrichFix,
  type RouteContext,
} from '@/lib/feeder/position-store';
import { requireSession, canWatchTrip } from '@/lib/server-auth';

export const dynamic = 'force-dynamic';

const TICK_MS = 3000;
const MAX_STREAM_MS = 15 * 60 * 1000; // hard cap so zombie connections die
const ARRIVING_PROGRESS = 0.9;

/** Corridor geometry for a cab: DB vehicle + stage are authoritative. */
async function resolveRouteContext(cabId: string): Promise<RouteContext> {
  const vehicle = await db.vehicle.findUnique({
    where: { id: cabId },
    include: { stage: true },
  });
  if (vehicle?.stage) {
    const inbound = vehicle.direction !== 'outbound';
    return {
      origin: inbound
        ? { lat: vehicle.stage.lat, lng: vehicle.stage.lng }
        : TERMINUS_GPS,
      destination: inbound
        ? TERMINUS_GPS
        : { lat: vehicle.stage.lat, lng: vehicle.stage.lng },
      travelMin: vehicle.stage.travelMin,
    };
  }

  // Unknown cab / stageless vehicle — assume the Likoni inbound corridor
  // (the platform's busiest corridor) as a neutral default.
  const likoni = STAGES.find(s => s.id === 's-likoni-ferry') ?? STAGES[0];
  return {
    origin: { lat: likoni.lat, lng: likoni.lng },
    destination: TERMINUS_GPS,
    travelMin: likoni.travelMin,
  };
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Session required; passengers may watch only cabs they hold a booking on,
  // drivers only their own cab, admins any. Prevents free-riding on the live
  // position feed of arbitrary cabs.
  const { id: tripOrCabId } = await params;
  const auth = await requireSession();
  if ('res' in auth) {
    return new Response(
      `event: auth
data: ${JSON.stringify({ error: 'Sign in to track this trip' })}\n\n`,
      { status: 401, headers: { 'Content-Type': 'text/event-stream' } },
    );
  }
  const allowed = await canWatchTrip(auth.session, tripOrCabId);
  if (!allowed) {
    return new Response(
      `event: auth
data: ${JSON.stringify({ error: 'You are not a participant on this trip' })}\n\n`,
      { status: 403, headers: { 'Content-Type': 'text/event-stream' } },
    );
  }
  const ctx = await resolveRouteContext(tripOrCabId);
  const startedAt = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let lastPayload = '';

      const send = (payload: Record<string, unknown>) => {
        if (closed) return;
        const serialized = `data: ${JSON.stringify(payload)}\n\n`;
        if (serialized === lastPayload) return; // skip identical frames
        lastPayload = serialized;
        try {
          controller.enqueue(encoder.encode(serialized));
        } catch {
          cleanup();
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(interval);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      const tick = async () => {
        if (closed) return;
        if (Date.now() - startedAt > MAX_STREAM_MS) {
          send({ tripId: tripOrCabId, status: 'idle', timestamp: Date.now(), reason: 'stream_timeout' });
          cleanup();
          return;
        }

        const fix = await getFreshFix(tripOrCabId);
        if (!fix) {
          // No fresh GPS — honest heartbeat, no fabricated position.
          send({
            tripId: tripOrCabId,
            lat: null,
            lng: null,
            heading: null,
            speedKmh: null,
            progress: null,
            distanceKm: null,
            etaMin: null,
            status: 'idle',
            timestamp: Date.now(),
            reason: 'awaiting_gps',
          });
          return;
        }

        const e = enrichFix(fix, ctx);
        send({
          tripId: tripOrCabId,
          lat: fix.lat,
          lng: fix.lng,
          heading: fix.heading,
          speedKmh: fix.speedKmh,
          accuracyM: fix.accuracyM,
          progress: e.routeProgress,
          distanceKm: e.distanceKm,
          etaMin: e.etaMin,
          status: e.routeProgress >= ARRIVING_PROGRESS ? 'arriving' : 'en_route',
          isLive: fix.source === 'device',
          source: fix.source,
          timestamp: fix.recordedAt,
          fixAgeMs: Date.now() - fix.receivedAt,
        });
      };

      const interval = setInterval(tick, TICK_MS);

      req.signal.addEventListener('abort', cleanup);

      // First frame immediately so clients paint without waiting a tick
      await tick();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Long-lived SSE frames must not be buffered by proxies
      'X-Accel-Buffering': 'no',
    },
  });
}
