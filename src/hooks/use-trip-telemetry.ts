'use client';

import { useState, useEffect, useRef } from 'react';

export type TelemetrySource = 'device';

/**
 * A frame from the SSE trip stream.
 *
 * When the driver is actively pinging, lat/lng/eta are real numbers and
 * status is 'en_route' | 'arriving'.
 *
 * When the driver has stopped pinging (GPS lost, app backgrounded), the
 * server sends an honest idle heartbeat: lat/lng/etc are null and status is
 * 'idle'. The client keeps showing the last known position marked as stale.
 */
export type TelemetryData = {
  tripId: string;
  lat: number | null;
  lng: number | null;
  heading: number | null;
  speedKmh: number | null;
  accuracyM?: number | null;
  progress: number | null;
  distanceKm: number | null;
  etaMin: number | null;
  status: 'en_route' | 'arriving' | 'arrived' | 'idle';
  isLive?: boolean;
  source?: TelemetrySource;
  timestamp: number;
  fixAgeMs?: number;
};

export function useTripTelemetry(cabId: string | null, isEnabled: boolean = true) {
  const [telemetry, setTelemetry] = useState<TelemetryData | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  // Last frame that carried a real position — pinned while GPS drops out
  const lastLiveRef = useRef<TelemetryData | null>(null);

  useEffect(() => {
    if (!cabId || !isEnabled || typeof window === 'undefined') {
      // Deferred: no synchronous setState in the effect body.
      const t = setTimeout(() => setIsConnected(false), 0);
      return () => clearTimeout(t);
    }

    // New cab — drop any frame from the previous stream (deferred for the
    // same reason). The ref reset is synchronous and safe.
    const resetTimer = setTimeout(() => setTelemetry(null), 0);
    lastLiveRef.current = null;

    let eventSource: EventSource | null = null;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;

    function connect() {
      try {
        eventSource = new EventSource(`/api/trips/${cabId}/stream`);

        eventSource.onopen = () => {
          setIsConnected(true);
        };

        eventSource.onmessage = (event) => {
          try {
            const data: TelemetryData = JSON.parse(event.data);
            if (data.status === 'idle') {
              // Idle heartbeat: pin the last live frame for the map but surface
              // the stale status honestly — never fabricate movement.
              const lastLive = lastLiveRef.current;
              setTelemetry(lastLive ? { ...lastLive, status: 'idle', etaMin: null } : data);
            } else {
              lastLiveRef.current = data;
              setTelemetry(data);
            }
          } catch (err) {
            console.warn('Error parsing telemetry SSE data:', err);
          }
        };

        eventSource.onerror = () => {
          setIsConnected(false);
          if (eventSource) {
            eventSource.close();
            eventSource = null;
          }
          // Retry connection after 5 seconds
          reconnectTimeout = setTimeout(connect, 5000);
        };
      } catch (err) {
        console.warn('EventSource initialization fallback:', err);
      }
    }

    connect();

    return () => {
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (resetTimer) clearTimeout(resetTimer);
      if (eventSource) {
        eventSource.close();
      }
      setIsConnected(false);
    };
  }, [cabId, isEnabled]);

  // There is no local fallback position: the SSE stream is the only source of
  // truth. When it has delivered nothing (pre-departure, reconnect window) or
  // only idle heartbeats (GPS dropped), the UI says so — movement is never
  // fabricated client-side.

  return {
    telemetry,
    // True when the frame on screen came from a real device fix via the server
    isServerLive: isConnected && telemetry !== null && telemetry.status !== 'idle' && telemetry.isLive === true,
    isConnected,
  };
}
