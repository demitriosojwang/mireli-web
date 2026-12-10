'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Car, MapPin, Radio, ShieldCheck, Loader2 } from 'lucide-react';

type ShareData = {
  trip: {
    plateNumber: string | null;
    driverFirstName: string;
    stageName: string | null;
    cabStatus: string | null;
    passengerFirstName: string;
  };
  live: {
    lat: number | null;
    lng: number | null;
    progress?: number;
    etaMin?: number | null;
    speedKmh?: number | null;
    status: string;
  };
  pollAfterS: number;
};

export default function TripSharePage() {
  const params = useParams<{ id: string }>();
  const tripId = params?.id;

  const [token, setToken] = useState<string | null>(null);
  const [data, setData] = useState<ShareData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Token comes from ?token=... (share links look like /trip/c9?token=sh_xxx)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setToken(new URLSearchParams(window.location.search).get('token'));
    }
  }, []);

  useEffect(() => {
    if (!tripId || !token) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const res = await fetch(`/api/trips/${tripId}/share?token=${encodeURIComponent(token)}`);
        if (!alive) return;
        if (!res.ok) {
          setError('This share link is invalid or has been revoked.');
          return;
        }
        const json: ShareData = await res.json();
        setData(json);
        timer = setTimeout(poll, Math.max(5, json.pollAfterS ?? 10) * 1000);
      } catch {
        if (alive) timer = setTimeout(poll, 10_000);
      }
    };
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [tripId, token]);

  if (!token) {
    return (
      <ShareShell>
        <p className="text-sm text-muted-foreground">This link is missing its access token.</p>
      </ShareShell>
    );
  }
  if (error) {
    return (
      <ShareShell>
        <p className="text-sm text-destructive">{error}</p>
      </ShareShell>
    );
  }
  if (!data) {
    return (
      <ShareShell>
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </ShareShell>
    );
  }

  const live = data.live;

  return (
    <ShareShell>
      <div className="text-center">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          {data.trip.passengerFirstName}&apos;s trip home
        </p>
        <h1 className="text-2xl font-bold mt-1">
          {live.status === 'arriving' ? 'Arriving now' : live.status === 'en_route' ? 'On the way' : 'Not moving yet'}
        </h1>
        {live.etaMin != null && (
          <p className="text-sm text-muted-foreground mt-1">ETA ~{live.etaMin} min</p>
        )}
      </div>

      <Card className="border-primary/20">
        <CardContent className="p-4 space-y-2 text-sm">
          <Row label="Driver" value={data.trip.driverFirstName} />
          <Row label="Vehicle" value={data.trip.plateNumber ?? '—'} mono />
          <Row label="Stage" value={data.trip.stageName ?? '—'} />
          {live.progress != null && (
            <>
              <Row label="Progress" value={`${Math.round(live.progress * 100)}%`} />
              {live.speedKmh != null && <Row label="Speed" value={`${Math.round(live.speedKmh)} km/h`} />}
            </>
          )}
          <div className="pt-2">
            <div className="h-2 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-1000"
                style={{ width: `${Math.round((live.progress ?? 0) * 100)}%` }}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
        <Radio className="w-3 h-3 msafiri-live-dot" />
        {live.status === 'idle' ? 'Waiting for the cab to start moving' : 'Live — refreshes automatically'}
      </p>
      <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
        <ShieldCheck className="w-3 h-3 text-emerald-600" />
        Position shared by msafiri · only this trip is visible
      </p>
    </ShareShell>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-medium ${mono ? 'font-mono' : ''}`}>{value}</span>
    </div>
  );
}

function ShareShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-6 bg-background">
      <div className="flex items-center gap-2 text-primary">
        <Car className="w-5 h-5" />
        <span className="font-bold">msafiri · live trip</span>
      </div>
      {children}
      <p className="text-[10px] text-muted-foreground flex items-center gap-1">
        <MapPin className="w-3 h-3" /> Mombasa Terminus · Kenya Coast
      </p>
    </div>
  );
}
