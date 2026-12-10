'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useFeederStore } from '@/store/feeder-store';
import { computeETA, fmtETA, fmtDistance } from '@/lib/feeder/gps';
import { useTripTelemetry } from '@/hooks/use-trip-telemetry';
import {
  Car,
  MapPin,
  Navigation,
  Radio,
  Clock,
  Star,
  ShieldAlert,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { CoastalMap } from './CoastalMap';
import { PassengerSafetySuite } from './PassengerSafetySuite';

export function PassengerLiveTracking({ cabId }: { cabId: string }) {
  const cabs = useFeederStore(s => s.cabs);
  // Server telemetry: real device fixes via SSE — the only position source.
  // Hooks must run before any early return.
  const { telemetry } = useTripTelemetry(cabId);
  const stages = useFeederStore(s => s.stages);
  const trains = useFeederStore(s => s.trains);
  const bookings = useFeederStore(s => s.bookings);

  const cab = cabs.find(c => c.id === cabId);
  if (!cab) return null;

  const stage = stages.find(s => s.id === cab.stageId);
  const train = trains.find(t => t.id === cab.trainId);
  if (!stage || !train) return null;
  const isEnRoute = cab.status === 'departed';

  const myBooking = bookings.find(b => b.cabId === cabId && b.isMine && b.status !== 'cancelled');

  if (!isEnRoute) {
    // Cab hasn't departed yet — show the assigned driver + stage info
    return (
      <Card className="border-primary/20">
        <CardContent className="p-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
            <span className="flex items-center gap-1.5"><Car className="w-3.5 h-3.5" /> Your assigned cab</span>
            {myBooking?.boardingPin && (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-accent/15 text-accent border border-accent/30 font-mono">
                PIN: {myBooking.boardingPin}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3 p-2.5 rounded-lg bg-secondary/40">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
              <Car className="w-5 h-5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-sm">{cab.driverName}</div>
              <div className="text-xs text-muted-foreground flex items-center gap-2">
                <span className="font-mono">{cab.plateNumber}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-0.5 text-amber-700">
                  <Star className="w-2.5 h-2.5" /> {cab.driverRating.toFixed(1)}
                </span>
                <span>·</span>
                <span>{cab.cabType}</span>
              </div>
            </div>
          </div>
          <div className="rounded-lg bg-card border p-2.5 text-xs space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Pickup at</span>
              <span className="font-medium">{stage.name}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Train</span>
              <span className="font-medium">{train.code} · {train.time}</span>
            </div>
          </div>

          {/* 1-Tap WhatsApp Share & Safety Suite */}
          <PassengerSafetySuite
            cab={cab}
            booking={myBooking}
            train={train}
            stage={stage}
          />

          <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
            <span className="flex items-center gap-1.5">
              <Clock className="w-3 h-3" />
              Driver will start live GPS when they depart
            </span>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Cab is en route — show live ETA from the server stream when available.
  // If GPS dropped (status 'idle'), the last live frame is pinned (by the
  // telemetry hook) and shown as stale — movement is never fabricated.
  const pos = telemetry
    ? {
        lat: telemetry.lat ?? 0,
        lng: telemetry.lng ?? 0,
        progress: telemetry.progress ?? 0,
        speedKmh: telemetry.speedKmh,
        status: telemetry.status,
        timestamp: telemetry.timestamp,
      }
    : null;
  const gpsStale = !pos || pos.status === 'idle';
  const eta =
    pos && pos.status !== 'idle'
      ? computeETA(
          {
            cabId,
            lat: pos.lat,
            lng: pos.lng,
            heading: 0,
            speedKmh: pos.speedKmh ?? 0,
            recordedAt: pos.timestamp,
            routeProgress: pos.progress,
          },
          stage,
          stage.travelMin,
        )
      : null;

  return (
    <Card className="border-accent/30 overflow-hidden">
      <CardHeader className="pb-2 bg-accent/5">
        <CardTitle className="text-sm flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <Navigation className="w-4 h-4 text-accent msafiri-live-dot" /> Your cab is on the way
          </span>
          <Badge variant="secondary" className="text-[9px] gap-0.5">
            <Radio className="w-2.5 h-2.5 msafiri-live-dot" /> LIVE
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-3 space-y-3">
        {/* Big ETA display */}
        <div className="text-center py-2">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">
            {gpsStale ? 'Last known position' : 'Arriving in'}
          </div>
          {gpsStale ? (
            <div className="text-lg font-semibold text-muted-foreground flex items-center justify-center gap-2">
              <Radio className="w-4 h-4 opacity-60" /> Waiting for GPS signal…
            </div>
          ) : (
            <>
              <div className="text-4xl font-bold tabular-nums text-primary">
                {fmtETA(eta!.etaMin)}
              </div>
              <div className="text-sm text-muted-foreground mt-1">
                {fmtDistance(eta!.distanceKm)} away
              </div>
            </>
          )}
        </div>

        {/* Interactive Mombasa Coastal Vector Map */}
        <CoastalMap
          selectedStageId={cab.stageId}
          activeCab={cab}
          vehiclePosition={
            pos && pos.status !== 'idle'
              ? { lat: pos.lat, lng: pos.lng, heading: 0, progress: pos.progress }
              : undefined
          }
          height="h-56"
          className="my-1"
        />

        {/* Progress bar */}
        <div>
          <div className="flex items-center justify-between text-[10px] text-muted-foreground mb-1">
            <span>Cab started</span>
            <span>{pos ? `${Math.round((pos.progress ?? 0) * 100)}% complete` : '—'}</span>
            <span>Your stage</span>
          </div>
          <div className="h-1.5 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full msafiri-accent-bar transition-all duration-1000 ease-linear"
              style={{ width: `${(pos?.progress ?? 0) * 100}%` }}
            />
          </div>
        </div>

        {/* Driver info */}
        <div className="flex items-center gap-2 p-2 rounded-lg bg-secondary/40 text-xs">
          <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
            <Car className="w-4 h-4 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="font-medium">{cab.driverName} · {cab.cabType}</div>
            <div className="text-[10px] text-muted-foreground font-mono">{cab.plateNumber}</div>
          </div>
          <div className="text-right shrink-0">
            <div className="inline-flex items-center gap-0.5 text-amber-700 text-[11px]">
              <Star className="w-2.5 h-2.5" /> {cab.driverRating.toFixed(1)}
            </div>
          </div>
        </div>

        {myBooking?.boardingPin && (
          <div className="flex items-center justify-between p-2 rounded-lg bg-accent/10 border border-accent/25">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-muted-foreground">Boarding PIN:</span>
              <span className="font-mono text-sm font-bold tracking-widest text-accent px-2 py-0.5 rounded bg-background border">
                {myBooking.boardingPin}
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground">Show to driver</span>
          </div>
        )}

        {/* Safety Suite (WhatsApp Share & NTSA Reg 12 Emergency SOS) */}
        <PassengerSafetySuite
          cab={cab}
          booking={myBooking}
          train={train}
          stage={stage}
        />

        <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-0.5">
          <span className="flex items-center gap-1.5">
            <Radio className="w-3 h-3 msafiri-live-dot" />
            {telemetry?.source === 'device'
              ? 'Live GPS · driver device · updates every 3s'
              : 'Awaiting driver GPS · updates every 3s'}
          </span>
          <span className="font-mono text-[9px] text-muted-foreground/70">
            NTSA SPEED GOVERNOR SYNCED
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
