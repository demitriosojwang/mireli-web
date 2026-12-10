'use client';

import { useEffect, useRef, useState, useCallback } from 'react';

export type BroadcastState = {
  /** 'device' — real GPS. 'off' — not broadcasting (offline or no session). */
  source: 'device' | 'off';
  isBroadcasting: boolean;
  lastSentAt: number | null;
  error: string | null;
  /** Last fix accepted by the server (202), for status display. */
  lastAcceptedAt: number | null;
};

const REAL_MIN_INTERVAL_MS = 8000;    // respect the server rate limit (4 / 10s)
const HEARTBEAT_MS = 20_000;          // keepalive ping while parked at the stage
const ACCEPTABLE_ACCURACY_M = 500;    // ignore wildly inaccurate fixes

/**
 * Broadcasts this device's GPS position to POST /api/drivers/location.
 *
 * Identity is server-side: the session's driverProfileId decides which vehicle
 * is keyed — the cabId passed here is only a broadcast switch.
 *
 * While `enabled` the device streams real GPS (watchPosition), throttled to
 * respect the server rate limit. A slow heartbeat keeps dispatch's fix fresh
 * when the vehicle is stationary (watchPosition rarely re-fires when parked).
 */
export function useDriverLocationBroadcast(params: {
  /** Session vehicle id; null means no driver session — broadcasting is off. */
  cabId: string | null;
  /** Driver's online toggle / dispatcher enable switch. */
  enabled: boolean;
}) {
  const { cabId, enabled } = params;

  const [state, setState] = useState<BroadcastState>({
    source: 'off',
    isBroadcasting: false,
    lastSentAt: null,
    error: null,
    lastAcceptedAt: null,
  });

  const lastSentAtRef = useRef(0);
  const watchIdRef = useRef<number | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastFixRef = useRef<{
    lat: number;
    lng: number;
    heading: number | null;
    accuracyM: number | null;
    speedKmh: number | null;
  } | null>(null);

  const sendFix = useCallback(
    async (fix: {
      lat: number;
      lng: number;
      heading?: number | null;
      accuracyM?: number | null;
      speedKmh?: number | null;
    }) => {
      if (!cabId) return;
      try {
        const res = await fetch('/api/drivers/location', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cabId,
            lat: fix.lat,
            lng: fix.lng,
            heading: fix.heading ?? null,
            accuracyM: fix.accuracyM ?? null,
            speedKmh: fix.speedKmh ?? null,
            source: 'device',
            recordedAt: Date.now(),
          }),
          keepalive: true,
        });
        if (res.status === 429) {
          setState(s => ({ ...s, error: 'Rate limited — slowing down pings' }));
        } else if (res.status === 403) {
          // Compliance-suspended or no verified profile — stop hammering.
          setState(s => ({ ...s, error: 'Broadcast unavailable for this account', isBroadcasting: false }));
        } else if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          setState(s => ({ ...s, error: body.error ?? `Ingest failed (${res.status})` }));
        } else {
          lastSentAtRef.current = Date.now();
          setState(s => ({
            ...s,
            source: 'device',
            isBroadcasting: true,
            lastSentAt: lastSentAtRef.current,
            lastAcceptedAt: Date.now(),
            error: null,
          }));
        }
      } catch {
        setState(s => ({ ...s, error: 'Network error — position not sent' }));
      }
    },
    [cabId],
  );

  useEffect(() => {
    lastFixRef.current = null;
    if (!enabled || !cabId || typeof window === 'undefined') {
      // Deferred: no synchronous setState in the effect body.
      const t = setTimeout(() => setState(s => ({ ...s, source: 'off', isBroadcasting: false, error: null })), 0);
      return () => clearTimeout(t);
    }

    if (!('geolocation' in navigator)) {
      const t = setTimeout(
        () => setState(s => ({ ...s, source: 'off', isBroadcasting: false, error: 'This device does not support GPS' })),
        0,
      );
      return () => clearTimeout(t);
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      position => {
        const acc = position.coords.accuracy ?? null;
        if (acc !== null && acc > ACCEPTABLE_ACCURACY_M) return; // skip garbage fixes

        const now = Date.now();
        const fix = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          heading: position.coords.heading !== null && Number.isFinite(position.coords.heading) ? position.coords.heading : null,
          accuracyM: acc,
          // Geolocation API reports speed in m/s
          speedKmh:
            position.coords.speed !== null && Number.isFinite(position.coords.speed)
              ? Math.round(position.coords.speed * 3.6)
              : null,
        };
        lastFixRef.current = fix;
        if (now - lastSentAtRef.current < REAL_MIN_INTERVAL_MS) return;
        void sendFix(fix);
      },
      err => {
        const message =
          err.code === err.PERMISSION_DENIED
            ? 'Location permission denied — enable it to appear on the dispatch map'
            : err.code === err.POSITION_UNAVAILABLE
              ? 'GPS position unavailable'
              : 'GPS timeout — retrying';
        setState(s => ({ ...s, error: message }));
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 },
    );

    // Stationary heartbeat: watchPosition stops re-firing when parked, but
    // dispatch needs fresh fixes to keep the cab marked "live" (<90s TTL).
    heartbeatRef.current = setInterval(() => {
      if (lastFixRef.current) void sendFix(lastFixRef.current);
    }, HEARTBEAT_MS);

    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      if (heartbeatRef.current !== null) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
      }
    };
  }, [cabId, enabled, sendFix]);

  return state;
}
