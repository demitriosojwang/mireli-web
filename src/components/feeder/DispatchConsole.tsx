'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { useFeederStore } from '@/store/feeder-store';
import {
  Anchor,
  Car,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Radio,
  RefreshCw,
  Shield,
  ShieldAlert,
  Phone,
  Train as TrainIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { CoastalMap } from './CoastalMap';

/**
 * Admin dispatch console — one control-room view of:
 *   1. Safety event feed (SOS etc.) with acknowledge/resolve actions
 *   2. Live fleet positions from the GPS ingest store (admin-gated snapshot)
 *   3. Train delays as published by the KRC status poller
 *
 * All three panels poll their endpoints on a shared refresh interval; the
 * corridor map overlays fresh cabs (green) and SOS pins (red, pulsing until
 * acknowledged).
 */

type SafetyEvent = {
  id: string;
  bookingId: string | null;
  reporterRole: string;
  kind: string;
  note: string | null;
  lat: number | null;
  lng: number | null;
  plateNumber: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  createdAt: string;
  // Enriched server-side for the admin feed — call-back contact for dispatch.
  reporterPhone?: string | null;
  reporterName?: string | null;
};

type FleetFix = {
  cabId: string;
  lat: number;
  lng: number;
  heading: number | null;
  speedKmh: number | null;
  source: 'device';
  recordedAt: number;
};

type TrainStatus = {
  id: string;
  code: string;
  time: string;
  direction: string;
  delayMinutes: number;
  status: string;
};

const REFRESH_MS = 10_000; // manual-refresh fallback throttle

export function DispatchConsole() {
  const [events, setEvents] = useState<SafetyEvent[]>([]);
  const [fixes, setFixes] = useState<FleetFix[]>([]);
  const [trains, setTrains] = useState<TrainStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  // 'connecting' → 'live' | 'polling' (SSE unavailable → interval fallback)
  const [streamState, setStreamState] = useState<'connecting' | 'live' | 'polling'>('connecting');
  const { toast } = useToast();
  // Latest load function for the fallback poller without re-subscribing SSE.
  const loadRef = useRef<(initial?: boolean) => Promise<void>>(async () => {});
  // Tracks whether the first snapshot has arrived (read inside timers).
  const lastRefreshRef = useRef<number | null>(null);

  const load = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    else setRefreshing(true);
    try {
      const [safetyRes, fixesRes, trainsRes] = await Promise.all([
        fetch('/api/safety/sos'),
        fetch('/api/drivers/location'),
        fetch('/api/trains'),
      ]);
      if (!safetyRes.ok || !fixesRes.ok || !trainsRes.ok) {
        throw new Error(`Dispatch feed error (${safetyRes.status}/${fixesRes.status}/${trainsRes.status})`);
      }
      const [safety, fleet, trainsData] = await Promise.all([
        safetyRes.json(),
        fixesRes.json(),
        trainsRes.json(),
      ]);
      setEvents(safety.events ?? []);
      setFixes(fleet.fixes ?? []);
      setTrains(trainsData.trains ?? []);
      lastRefreshRef.current = Date.now();
      setLastRefresh(Date.now());
    } catch (err) {
      if (initial) {
        toast({
          title: 'Dispatch feed unavailable',
          description: err instanceof Error ? err.message : 'Unknown error',
          variant: 'destructive',
        });
      }
    } finally {
      if (initial) setLoading(false);
      else setRefreshing(false);
    }
  }, [toast]);

  // Keep the fallback poller's view of `load` current without re-subscribing
  // the SSE effect when `load` identity changes.
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  // Primary feed: Server-Sent Events. One connection pushes the initial
  // snapshot and then only per-panel deltas — no polling. If SSE cannot be
  // established, fall back to the 10s REST poll so the room never goes dark.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let es: EventSource | null = null;
    let pollIv: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const startPolling = () => {
      if (pollIv || disposed) return;
      setStreamState('polling');
      pollIv = setInterval(() => void loadRef.current?.(false), REFRESH_MS);
    };

    const stopPolling = () => {
      if (pollIv) clearInterval(pollIv);
      pollIv = null;
    };

    const connect = () => {
      if (disposed) return;
      es = new EventSource('/api/dispatch/stream');

      es.addEventListener('snapshot', e => {
        const data = JSON.parse((e as MessageEvent).data) as {
          safety: SafetyEvent[];
          fixes: FleetFix[];
          trains: TrainStatus[];
          at: number;
        };
        setEvents(data.safety ?? []);
        setFixes(data.fixes ?? []);
        setTrains(data.trains ?? []);
        lastRefreshRef.current = data.at ?? Date.now();
        setLastRefresh(data.at ?? Date.now());
        setLoading(false);
        setStreamState('live');
        stopPolling();
      });

      es.addEventListener('delta', e => {
        const data = JSON.parse((e as MessageEvent).data) as {
          panel: 'fleet' | 'safety' | 'trains';
          fixes?: FleetFix[];
          events?: SafetyEvent[];
          trains?: TrainStatus[];
        };
        if (data.panel === 'fleet' && data.fixes) setFixes(data.fixes);
        else if (data.panel === 'safety' && data.events) setEvents(data.events);
        else if (data.panel === 'trains' && data.trains) setTrains(data.trains);
        lastRefreshRef.current = Date.now();
        setLastRefresh(Date.now());
      });

      es.addEventListener('auth', () => {
        // Session lost — EventSource will keep retrying; poll covers UI in
        // the meantime and a fresh sign-in flips back to SSE on reconnect.
        startPolling();
      });

      es.onerror = () => {
        // EventSource auto-reconnects. Poll while the stream is down so the
        // feed keeps updating; the next snapshot switches us back.
        setStreamState(s => (s === 'live' ? 'connecting' : s));
        startPolling();
      };
    };

    connect();

    // Boot safety net: if no snapshot has arrived in 4s, poll (and clear the
    // loading spinner) immediately.
    reconnectTimer = setTimeout(() => {
      if (!disposed && lastRefreshRef.current === null) void loadRef.current?.(true);
    }, 4000);

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      stopPolling();
      if (es) es.close();
    };
  }, []);

  async function updateEvent(eventId: string, status: 'acknowledged' | 'resolved') {
    setActionBusy(eventId + status);
    try {
      const res = await fetch('/api/safety/sos', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, status }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setEvents(prev =>
        prev.map(e => (e.id === eventId ? { ...e, status: status as SafetyEvent['status'] } : e)),
      );
      toast({
        title: status === 'acknowledged' ? 'Event acknowledged' : 'Event resolved',
        description: status === 'acknowledged'
          ? 'You are on record as responding.'
          : 'Closed out of the dispatch queue.',
      });
    } catch (err) {
      toast({
        title: 'Update failed',
        description: err instanceof Error ? err.message : 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setActionBusy(null);
    }
  }

  const openEvents = useMemo(() => events.filter(e => e.status === 'open'), [events]);
  const acknowledged = useMemo(() => events.filter(e => e.status === 'acknowledged'), [events]);
  const delayedTrains = useMemo(() => trains.filter(t => t.delayMinutes > 0 || t.status !== 'on_time'), [trains]);

  /** Stage positions for SOS pins that lack coordinates (fallback projection). */
  const sosPins = useMemo(() => {
    return events
      .filter(e => e.status !== 'resolved')
      .filter(e => e.lat !== null && e.lng !== null)
      .map(e => ({ id: e.id, lat: e.lat as number, lng: e.lng as number, status: e.status }));
  }, [events]);

  if (loading) {
    return (
      <Card>
        <CardContent className="py-8 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" /> Bringing the control room online…
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {/* Control-room header strip */}
      <div className="grid grid-cols-3 gap-2">
        <Metric
          icon={<ShieldAlert className={cn('w-4 h-4', openEvents.length > 0 ? 'text-destructive' : 'text-emerald-600')} />}
          label="Open SOS"
          value={String(openEvents.length)}
          sub={`${acknowledged.length} being handled`}
          danger={openEvents.length > 0}
        />
        <Metric
          icon={<Car className="w-4 h-4 text-emerald-600" />}
          label="Cabs live"
          value={String(fixes.length)}
          sub="fresh GPS fixes (<90s)"
        />
        <Metric
          icon={<TrainIcon className={cn('w-4 h-4', delayedTrains.length > 0 ? 'text-amber-600' : 'text-emerald-600')} />}
          label="Delayed trains"
          value={String(delayedTrains.length)}
          sub={delayedTrains.length > 0 ? `${Math.max(...delayedTrains.map(t => t.delayMinutes))} min worst` : 'all on time'}
          danger={delayedTrains.length > 0}
        />
      </div>

      {/* Corridor map with live fleet + SOS overlay */}
      <Card className="overflow-hidden">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Radio className="w-4 h-4 text-accent" /> Mombasa corridor — live
            </span>
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded-full border',
                  streamState === 'live'
                    ? 'bg-emerald-500/10 text-emerald-700 border-emerald-500/25'
                    : streamState === 'polling'
                      ? 'bg-amber-500/10 text-amber-700 border-amber-500/25'
                      : 'bg-muted text-muted-foreground border-border',
                )}
                title={
                  streamState === 'live'
                    ? 'Server push connected — updates arrive instantly'
                    : streamState === 'polling'
                      ? 'Push unavailable — falling back to 10s polling'
                      : 'Connecting to the live feed…'
                }
              >
                <span className={cn('w-1.5 h-1.5 rounded-full', streamState === 'live' && 'animate-pulse bg-emerald-500', streamState === 'polling' && 'bg-amber-500')} />
                {streamState === 'live' ? 'LIVE' : streamState === 'polling' ? 'POLL 10s' : '…'}
              </span>
              <button
                onClick={() => void load(false)}
                className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground"
              >
                <RefreshCw className={cn('w-3 h-3', refreshing && 'animate-spin')} />
                {lastRefresh ? `refreshed ${new Date(lastRefresh).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'refresh'}
              </button>
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <CorridorMapWithOverlay fixes={fixes} sosPins={sosPins} />
          <div className="flex items-center gap-4 mt-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500" /> cab (device GPS)
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-destructive animate-pulse" /> SOS
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Two-up: safety feed + train board */}
      <div className="grid md:grid-cols-2 gap-3">
        {/* Safety event feed */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-destructive" /> Safety feed
              {openEvents.length > 0 && (
                <Badge variant="destructive" className="text-[9px] h-4 ml-auto animate-pulse">
                  {openEvents.length} open
                </Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-2">
            {events.length === 0 && (
              <div className="text-center text-xs text-muted-foreground py-4">
                No open safety events. Quiet shift.
              </div>
            )}
            {events.slice(0, 8).map(e => (
              <div
                key={e.id}
                className={cn(
                  'p-2.5 rounded-lg border text-xs space-y-1.5',
                  e.status === 'open'
                    ? 'border-destructive/30 bg-destructive/5'
                    : e.status === 'acknowledged'
                      ? 'border-amber-300 bg-amber-50/40 dark:bg-amber-950/20'
                      : 'border-border opacity-60',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className={cn('w-3.5 h-3.5', e.status === 'open' ? 'text-destructive' : 'text-muted-foreground')} />
                    {e.kind.toUpperCase()}
                    <span className="text-muted-foreground font-normal">via {e.reporterRole}</span>
                  </span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">
                    {new Date(e.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="text-muted-foreground">
                  {e.plateNumber ? `Plate ${e.plateNumber}` : 'No vehicle linked'}
                  {e.lat !== null && e.lng !== null && ` · ${e.lat.toFixed(4)}, ${e.lng.toFixed(4)}`}
                </div>
                {(e.reporterPhone || e.reporterName) && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-foreground font-medium">
                      {e.reporterName ? `${e.reporterName} · ` : ''}{e.reporterPhone}
                    </span>
                    {e.reporterPhone && (
                      <a
                        href={`tel:${e.reporterPhone}`}
                        className="inline-flex items-center gap-1 text-[10px] text-accent font-semibold hover:underline"
                      >
                        <Phone className="w-2.5 h-2.5" /> Call back
                      </a>
                    )}
                  </div>
                )}
                {e.note && <div className="text-foreground/80 italic">“{e.note}”</div>}
                {e.status !== 'resolved' && (
                  <div className="flex gap-1.5 pt-0.5">
                    {e.status === 'open' && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-6 text-[10px] px-2"
                        disabled={actionBusy === e.id + 'acknowledged'}
                        onClick={() => void updateEvent(e.id, 'acknowledged')}
                      >
                        <Clock className="w-3 h-3 mr-1" /> Acknowledge
                      </Button>
                    )}
                    <Button
                      size="sm"
                      className="h-6 text-[10px] px-2 bg-emerald-600 hover:bg-emerald-700"
                      disabled={actionBusy === e.id + 'resolved'}
                      onClick={() => void updateEvent(e.id, 'resolved')}
                    >
                      <CheckCircle2 className="w-3 h-3 mr-1" /> Resolve
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Train delay board */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <TrainIcon className="w-4 h-4 text-primary" /> Train status board
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0 space-y-1.5">
            {trains.length === 0 && (
              <div className="text-center text-xs text-muted-foreground py-4">No trains scheduled.</div>
            )}
            {trains.map(t => {
              const delayed = t.delayMinutes > 0 || t.status !== 'on_time';
              return (
                <div
                  key={t.id}
                  className={cn(
                    'flex items-center justify-between p-2 rounded-lg border text-xs',
                    t.status === 'cancelled'
                      ? 'border-destructive/40 bg-destructive/5'
                      : delayed
                        ? 'border-amber-300 bg-amber-50/40 dark:bg-amber-950/20'
                        : 'border-border',
                  )}
                >
                  <div className="min-w-0">
                    <div className="font-semibold flex items-center gap-1.5">
                      <span className="tabular-nums">{t.time}</span>
                      <span className="truncate">{t.code}</span>
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {t.direction === 'inbound' ? 'Departs Mombasa' : 'Arrives Mombasa'}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {t.status === 'cancelled' ? (
                      <Badge variant="destructive" className="text-[10px]">Cancelled</Badge>
                    ) : t.delayMinutes > 0 ? (
                      <Badge className="text-[10px] bg-amber-100 text-amber-800 hover:bg-amber-100">
                        +{t.delayMinutes} min
                      </Badge>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600 font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> On time
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            {delayedTrains.length === 0 && trains.length > 0 && (
              <div className="text-[10px] text-muted-foreground text-center pt-1">
                All services on time. Delay data via the KRC status poller.
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** Map + overlay: renders stages, then live cab and SOS markers on top. */
function CorridorMapWithOverlay({
  fixes,
  sosPins,
}: {
  fixes: FleetFix[];
  sosPins: Array<{ id: string; lat: number; lng: number; status: string }>;
}) {
  return (
    <div className="relative">
      <CoastalMap height="h-80" showFerryBanner={false} />
      {/* Live fleet + SOS overlays are absolutely positioned over the SVG map
          using the same projection math; see projectShared note below. */}
      <MapOverlay fixes={fixes} sosPins={sosPins} />
    </div>
  );
}

/**
 * HTML overlay positioned with the same projection as CoastalMap.
 * Kept in sync by importing the shared constants — if the map's bounds change,
 * update them in one place (lib/feeder/map-projection).
 */
function MapOverlay({ fixes, sosPins }: { fixes: FleetFix[]; sosPins: Array<{ id: string; lat: number; lng: number; status: string }> }) {
  return (
    <>
      {fixes.map(f => {
        const pos = projectShared(f.lat, f.lng);
        return (
          <div
            key={`fix-${f.cabId}`}
            className="absolute z-10 pointer-events-none"
            style={{ left: `${pos.xPct}%`, top: `${pos.yPct}%`, transform: 'translate(-50%, -50%)' }}
          >
            <div
              className={cn(
                'w-3 h-3 rounded-full border-2 border-white shadow',
                'bg-emerald-500',
              )}
              title={`Cab ${f.cabId} · ${f.speedKmh ?? '?'} km/h`}
            />
          </div>
        );
      })}
      {sosPins.map(p => {
        const pos = projectShared(p.lat, p.lng);
        return (
          <div
            key={`sos-${p.id}`}
            className="absolute z-20 pointer-events-none"
            style={{ left: `${pos.xPct}%`, top: `${pos.yPct}%`, transform: 'translate(-50%, -50%)' }}
          >
            <span className="relative flex h-4 w-4">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-60" />
              <span className="relative inline-flex rounded-full h-4 w-4 bg-destructive border-2 border-white shadow" />
            </span>
          </div>
        );
      })}
    </>
  );
}

// Projection shared with CoastalMap's math (bounds + margins must match).
const MIN_LAT = -4.3;
const MAX_LAT = -3.92;
const MIN_LNG = 39.5;
const MAX_LNG = 39.76;

function projectShared(lat: number, lng: number): { xPct: number; yPct: number } {
  const normX = (lng - MIN_LNG) / (MAX_LNG - MIN_LNG);
  const normY = (MAX_LAT - lat) / (MAX_LAT - MIN_LAT);
  // CoastalMap draws inside a 400x480 viewBox with a 20px margin; as percentages
  // of the rendered box: x = (normX*360+20)/400, y = (normY*440+20)/480.
  return { xPct: ((normX * 360 + 20) / 400) * 100, yPct: ((normY * 440 + 20) / 480) * 100 };
}

function Metric({
  icon,
  label,
  value,
  sub,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
  danger?: boolean;
}) {
  return (
    <Card className={cn(danger && 'border-destructive/40 bg-destructive/5')}>
      <CardContent className="p-2.5">
        <div className="flex items-center gap-1 text-[10px] uppercase tracking-wide text-muted-foreground">
          {icon}
          {label}
        </div>
        <div className="text-lg font-bold tabular-nums">{value}</div>
        <div className="text-[10px] text-muted-foreground">{sub}</div>
      </CardContent>
    </Card>
  );
}
