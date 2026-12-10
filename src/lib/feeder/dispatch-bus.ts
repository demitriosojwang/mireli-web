// Dispatch event bus — in-process pub/sub connecting producers to SSE consumers.
//
// Events published here originate from the platform's own write paths:
//   - GPS ingestion   (POST /api/drivers/location → setFix)
//   - Safety events   (POST/PATCH /api/safety/sos)
//   - Train updates   (cron poller /api/cron/train-status)
//
// Consumers: the admin SSE endpoint /api/dispatch/stream. This is a
// same-process channel for a single Next.js server; it does NOT survive
// process restarts and does not fan out across instances (for multi-instance
// deployments, back the bus with Redis pub/sub using the same interface).
//
// Design notes:
//   - `emit` is SYNCHRONOUS and never awaits subscriber handlers, so producers
//     (e.g. the GPS ingest hot path) never block on slow consumers.
//   - Subscriber exceptions are isolated — one broken handler cannot break
//     other consumers or the producer.
//   - `publish` is a best-effort async wrapper used by write paths that want
//     failures logged without affecting the response.

export type DispatchEvent =
  | { type: 'fleet'; cabId: string; recordedAt: number }
  | { type: 'safety'; eventId: string }
  | { type: 'trains'; trainId: string };

export type DispatchListener = (event: DispatchEvent) => void;

type BusState = {
  listeners: Set<DispatchListener>;
  stats: { emitted: number; delivered: number; dropped: number };
};

// Module-singleton bus. Next.js may evaluate modules multiple times in dev
// (route compilation), so stash it on globalThis to keep one bus per process.
const GLOBAL_KEY = '__msafiri_dispatch_bus__';

const bus: BusState =
  ((globalThis as Record<string, unknown>)[GLOBAL_KEY] as BusState | undefined) ?? {
    listeners: new Set<DispatchListener>(),
    stats: { emitted: 0, delivered: 0, dropped: 0 },
  };
(globalThis as Record<string, unknown>)[GLOBAL_KEY] = bus;

/** Subscribe to dispatch events. Returns an unsubscribe function. */
export function subscribeDispatch(listener: DispatchListener): () => void {
  bus.listeners.add(listener);
  return () => {
    bus.listeners.delete(listener);
  };
}

/** Fire-and-forget emit — synchronous, never throws, never blocks. */
export function emitDispatch(event: DispatchEvent): void {
  bus.stats.emitted += 1;
  for (const listener of bus.listeners) {
    try {
      listener(event);
      bus.stats.delivered += 1;
    } catch {
      bus.stats.dropped += 1;
      // Isolated: a broken subscriber must not affect others or the producer.
    }
  }
}

/**
 * Async wrapper for write paths that prefer best-effort logging. Mirrors
 * `emitDispatch` but survives an async listener via void-callback pattern —
 * listeners are still expected synchronous; async work is the handler's job.
 */
export function publishDispatch(event: DispatchEvent): void {
  try {
    emitDispatch(event);
  } catch {
    bus.stats.dropped += 1;
  }
}

/** Test/diagnostics hook: current bus stats. */
export function getDispatchBusStats(): BusState['stats'] {
  return { ...bus.stats };
}
