"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/site-chrome";
import { RefreshCw, MapPin, Navigation } from "lucide-react";

type ShareView = {
  code: string;
  status: string;
  pickupLabel: string;
  dropoffLabel: string;
  position: { lat: number; lng: number; recordedAt: string } | null;
};

const STATUS_LABEL: Record<string, string> = {
  confirmed: "Driver being matched",
  driver_assigned: "Driver on the way",
  in_progress: "On the way",
  completed: "Trip completed",
  cancelled: "Trip cancelled",
};

const STALE_MS = 90_000;

export default function ShareTripPage() {
  const { token } = useParams<{ token: string }>();
  const [view, setView] = useState<ShareView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/city-rides/share/${encodeURIComponent(token)}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "This shared trip link is not valid.");
      setView(data);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "This shared trip is unavailable.");
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => void load(), 5000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [load]);

  const fresh = view?.position && Date.now() - new Date(view.position.recordedAt).getTime() <= STALE_MS;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <SiteHeader subtitle="Shared trip" />
      <main className="mx-auto w-full max-w-md flex-1 px-4 py-6 sm:max-w-lg sm:px-6">
        {loading && !view ? (
          <div className="space-y-3" aria-busy>
            <div className="h-6 w-40 animate-pulse rounded bg-muted" />
            <div className="h-24 animate-pulse rounded-2xl bg-muted" />
          </div>
        ) : error && !view ? (
          <div className="rounded-2xl border bg-card p-5 text-sm">
            <p className="font-semibold text-foreground">Link unavailable</p>
            <p className="mt-1 text-muted-foreground">{error}</p>
            <Link href="/" className="mt-4 inline-flex text-sm font-semibold text-primary underline underline-offset-2">Open Mireli</Link>
          </div>
        ) : view ? (
          <div className="space-y-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">Live trip</p>
              <h1 className="mt-1 text-xl font-bold tracking-tight text-foreground">
                {STATUS_LABEL[view.status] ?? view.status}
              </h1>
              <p className="mt-1 text-xs text-muted-foreground">Booking {view.code} · updates every 5 seconds</p>
            </div>

            <div className="rounded-2xl border bg-card p-4">
              <div className="flex items-start gap-3">
                <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 text-sm">
                  <p className="truncate font-semibold text-foreground">{view.pickupLabel}</p>
                  <p className="truncate font-semibold text-foreground">{view.dropoffLabel}</p>
                </div>
              </div>
              <div className="mt-4 border-t pt-3">
                {fresh && view.position ? (
                  <p className="flex items-center gap-2 text-sm">
                    <Navigation className="size-4 text-primary" aria-hidden />
                    <span className="tabular-nums text-foreground">
                      {view.position.lat.toFixed(5)}, {view.position.lng.toFixed(5)}
                    </span>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {view.position ? "Waiting for the next position update." : "The driver has not shared a position yet."}
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => void load()}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold text-foreground hover:bg-secondary"
            >
              <RefreshCw className="size-4" aria-hidden /> Refresh
            </button>
            <p className="text-[11px] text-muted-foreground">
              This link shows only the trip status and a recent position. No name, phone number or payment detail is shared.
            </p>
          </div>
        ) : null}
      </main>
      <SiteFooter />
    </div>
  );
}
