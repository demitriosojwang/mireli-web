import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  subscribeDispatch,
  emitDispatch,
  publishDispatch,
  getDispatchBusStats,
} from '@/lib/feeder/dispatch-bus';

// The bus is a globalThis singleton; tests must start from a clean listener
// set. Import order guarantees the module is evaluated; clear via unsubscribe.
const cleanupFns: Array<() => void> = [];
function track(unsub: () => void) {
  cleanupFns.push(unsub);
  return unsub;
}

beforeEach(() => {
  for (const fn of cleanupFns.splice(0)) fn();
});

// ─── Bus semantics ───

describe('dispatch bus — pub/sub', () => {
  it('delivers an event to every subscriber', () => {
    const a = vi.fn();
    const b = vi.fn();
    track(subscribeDispatch(a));
    track(subscribeDispatch(b));

    emitDispatch({ type: 'fleet', cabId: 'veh-1', recordedAt: 1 });
    emitDispatch({ type: 'safety', eventId: 'evt-1' });
    emitDispatch({ type: 'trains', trainId: 't-1' });

    expect(a).toHaveBeenCalledTimes(3);
    expect(b).toHaveBeenCalledTimes(3);
    expect(a).toHaveBeenLastCalledWith({ type: 'trains', trainId: 't-1' });
  });

  it('stops delivering after unsubscribe', () => {
    const a = vi.fn();
    const unsub = track(subscribeDispatch(a));
    emitDispatch({ type: 'safety', eventId: 'evt-1' });
    unsub();
    emitDispatch({ type: 'safety', eventId: 'evt-2' });
    expect(a).toHaveBeenCalledTimes(1);
  });

  it('isolates a throwing subscriber — others still receive the event', () => {
    const bad = vi.fn(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    track(subscribeDispatch(bad));
    track(subscribeDispatch(good));

    expect(() => emitDispatch({ type: 'fleet', cabId: 'v', recordedAt: 0 })).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    expect(getDispatchBusStats().dropped).toBeGreaterThanOrEqual(1);
  });

  it('emitDispatch never blocks the producer (synchronous, void return)', () => {
    track(subscribeDispatch(() => {
      /* heavy work is the handler's problem; emit stays sync */
    }));
    const t0 = Date.now();
    emitDispatch({ type: 'fleet', cabId: 'v', recordedAt: 0 });
    expect(Date.now() - t0).toBeLessThan(50);
  });

  it('publishDispatch swallows subscriber errors (producer-safe wrapper)', () => {
    track(subscribeDispatch(() => {
      throw new Error('nope');
    }));
    expect(() => publishDispatch({ type: 'safety', eventId: 'e' })).not.toThrow();
  });

  it('multiple streams each get their own copy of every event', () => {
    const streamA = vi.fn();
    const streamB = vi.fn();
    track(subscribeDispatch(streamA));
    track(subscribeDispatch(streamB));

    emitDispatch({ type: 'fleet', cabId: 'veh-9', recordedAt: 42 });
    expect(streamA).toHaveBeenCalledWith({ type: 'fleet', cabId: 'veh-9', recordedAt: 42 });
    expect(streamB).toHaveBeenCalledWith({ type: 'fleet', cabId: 'veh-9', recordedAt: 42 });
  });
});
