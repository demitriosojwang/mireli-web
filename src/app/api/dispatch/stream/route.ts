// Dispatch SSE stream — one connection feeds the whole control room.
//
//   GET /api/dispatch/stream   (admin session required)
//
// On connect the client receives a `snapshot` event (safety feed, fleet
// fixes, train statuses — the same shapes as the REST routes). Afterwards
// the connection sits idle until a producer mutates one of the three panels:
//
//   driver GPS fix → /api/drivers/location  → bus event {type:'fleet'}
//   SOS raised/ack/resolved → /api/safety/sos → bus event {type:'safety'}
//   cron train update → /api/cron/train-status → bus event {type:'trains'}
//
// Each bus event triggers a `delta` event carrying ONLY the affected panel,
// so a GPS ping never re-sends the safety feed and vice versa. A keep-alive
// comment pings through proxies; the stream hard-caps so zombie connections
// die and clients reconnect (EventSource does this natively).
//
// Access: requireRole('admin') — the same gate as the REST dispatch routes.
// Fail-closed: 401/403 are delivered as an `auth` SSE event, consistent with
// /api/trips/[id]/stream.

import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/server-auth';
import { subscribeDispatch, type DispatchEvent } from '@/lib/feeder/dispatch-bus';
import {
  loadSafetyFeed,
  loadFleetFixes,
  loadTrainStatuses,
} from '@/lib/feeder/dispatch-feed';

export const dynamic = 'force-dynamic';

const MAX_STREAM_MS = 30 * 60 * 1000; // recycle connections every 30 min
const KEEPALIVE_MS = 25_000;          // comment ping through proxies

export async function GET(req: NextRequest) {
  const auth = await requireRole('admin');
  if ('res' in auth) {
    return new Response(
      `event: auth\ndata: ${JSON.stringify({ error: 'Dispatch feed is admin-only' })}\n\n`,
      { status: 401, headers: { 'Content-Type': 'text/event-stream' } },
    );
  }

  const encoder = new TextEncoder();
  const startedAt = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const send = (eventName: 'snapshot' | 'delta' | 'auth', payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
        } catch {
          cleanup();
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepalive);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      // Panel loaders with per-connection serialization: deltas are computed
      // sequentially so a burst of GPS pings cannot stack parallel DB reads.
      // Coalescing note: each bus event enqueues its own delta; a burst of
      // pings for the same panel sends several frames — acceptable, since the
      // client just replaces panel state. Collapsing would need change-keys.
      let tail: Promise<void> = Promise.resolve();
      const enqueueDelta = (panel: 'fleet' | 'safety' | 'trains') => {
        if (closed) return;
        tail = tail.then(async () => {
          if (closed) return;
          try {
            if (panel === 'fleet') {
              const fixes = await loadFleetFixes();
              send('delta', { panel, fixes });
            } else if (panel === 'safety') {
              const events = await loadSafetyFeed();
              send('delta', { panel, events });
            } else {
              const trains = await loadTrainStatuses();
              send('delta', { panel, trains });
            }
          } catch (err) {
            // Push failed (transient DB hiccup) — the client's next reconnect
            // snapshot or manual refresh recovers; log and carry on.
            console.warn('dispatch delta failed:', err);
          }
        });
        void tail.catch(() => undefined);
      };

      const onEvent = (event: DispatchEvent) => {
        if (event.type === 'fleet') enqueueDelta('fleet');
        else if (event.type === 'safety') enqueueDelta('safety');
        else enqueueDelta('trains');
      };
      const unsubscribe = subscribeDispatch(onEvent);

      const keepalive = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keepalive\n\n`));
        } catch {
          cleanup();
        }
      }, KEEPALIVE_MS);

      req.signal.addEventListener('abort', cleanup);

      // Hard cap: end the stream so the client's EventSource reconnects.
      setTimeout(() => {
        if (closed) return;
        send('auth', { reason: 'stream_recycled' });
        cleanup();
      }, MAX_STREAM_MS);

      // Initial snapshot — paint the control room without waiting for activity.
      try {
        const [safety, fixes, trains] = await Promise.all([
          loadSafetyFeed(),
          loadFleetFixes(),
          loadTrainStatuses(),
        ]);
        send('snapshot', { safety, fixes, trains, at: Date.now() });
      } catch (err) {
        console.error('dispatch snapshot failed:', err);
        send('auth', { error: 'Dispatch feed temporarily unavailable' });
        cleanup();
      }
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
