"use client";

import { useState } from "react";
import Link from "next/link";
import { useAdminData } from "@/components/admin/use-admin-data";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fmtDateTime } from "@/lib/format";
import type { OffstageQuoteFunnel } from "@/lib/offstage-quote-stats";

type OffstageQuotesResponse = OffstageQuoteFunnel & {
  recentFailures: {
    code: string;
    mode: "pin" | "address" | null;
    stageId: string | null;
    tripId: string | null;
    createdAt: string;
  }[];
};

const WINDOWS = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];

function pct(value: number): string {
  return `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
}

function codeTone(code: string): string {
  if (code === "QUOTE_UNAVAILABLE") return "bg-amber-100 text-amber-900 border-amber-200";
  if (code === "ADDRESS_TOO_FAR" || code === "LOCATION_OFF_ROUTE" || code === "NO_DRIVING_ROUTE") {
    return "bg-sky-100 text-sky-900 border-sky-200";
  }
  if (code === "TRIP_HAIL_LIMIT" || code === "OFFSTAGE_TRAIN_AT_RISK") {
    return "bg-violet-100 text-violet-900 border-violet-200";
  }
  return "bg-stone-100 text-stone-700 border-stone-200";
}

export default function AdminOffstageQuotes() {
  const [days, setDays] = useState(7);
  const { data, loading, error, refresh } = useAdminData<OffstageQuotesResponse>(
    `/api/admin/offstage-quotes?days=${days}`,
  );

  const failures = data?.failuresByCode ?? [];
  const maxFailure = failures.reduce((most, row) => Math.max(most, row.count), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">Off-stage hails</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Desired-location quotes by outcome: how many fail (and why), how many fall back to the
            plain stage fare, and how many become bookings. Read from the audit trail.
          </p>
        </div>
        <div className="flex gap-1.5">
          {WINDOWS.map((option) => (
            <button
              key={option.days}
              type="button"
              onClick={() => setDays(option.days)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                days === option.days ? "bg-primary text-primary-foreground" : "hover:bg-muted"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {loading && !data && (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Reading the quote trail…
          </CardContent>
        </Card>
      )}

      {error && (
        <Card role="alert" className="border-destructive/30 bg-destructive/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
            <span>Could not load the quote funnel: {error}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>
              Try again
            </Button>
          </CardContent>
        </Card>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Card>
              <CardContent className="p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Quotes attempted</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{data.quotes.attempted}</p>
                <p className="text-[11px] text-muted-foreground">
                  {data.quotes.ok} priced · {data.quotes.failed} failed
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Failure rate</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{pct(data.quotes.failureShare)}</p>
                <p className="text-[11px] text-muted-foreground">{data.quotes.failed} passengers sent away</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Stage-fare fallback</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{data.quotes.degraded}</p>
                <p className="text-[11px] text-muted-foreground">
                  {pct(data.quotes.degradedShareOfOk)} of priced quotes
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-3">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Converted to booking</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{data.conversions.bookings}</p>
                <p className="text-[11px] text-muted-foreground">
                  {pct(data.conversions.conversionShare)} of priced quotes
                  {data.conversions.degradedBookings > 0 ? ` · ${data.conversions.degradedBookings} on the fallback fare` : ""}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold">Failures by code</h2>
                <span className="text-[11px] text-muted-foreground">
                  {data.windowDays === 1 ? "last 24 hours" : `last ${data.windowDays} days`}
                </span>
              </div>
              {failures.length === 0 ? (
                <p className="mt-3 rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  No failed address quotes in this window. Every passenger who asked for a location
                  got a price.
                </p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {failures.map((row) => (
                    <li key={row.code} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <Badge variant="outline" className={codeTone(row.code)}>{row.code}</Badge>
                          <span className="text-muted-foreground">{pct(row.share)} of failures</span>
                        </div>
                        <span className="font-semibold tabular-nums">{row.count}</span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{ width: `${maxFailure ? Math.max(4, (row.count / maxFailure) * 100) : 0}%` }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold">Latest failures</h2>
                <Link href="/admin/audit" className="text-[11px] font-medium text-accent hover:underline">
                  Full audit log
                </Link>
              </div>
              {data.recentFailures.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">Nothing to show for this window.</p>
              ) : (
                <ul className="mt-2 divide-y text-xs">
                  {data.recentFailures.map((row, index) => (
                    <li key={`${row.createdAt}-${index}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className={codeTone(row.code)}>{row.code}</Badge>
                        {row.mode && <span className="text-muted-foreground">{row.mode === "pin" ? "map pin" : "typed address"}</span>}
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {row.stageId ?? "—"} / {row.tripId ?? "—"}
                        </span>
                      </div>
                      <span className="text-muted-foreground">{fmtDateTime(row.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Cached quotes are served without a new audit event, so these are live lookups only.
            Conversion counts bookings whose creation recorded an off-stage quote.
          </p>
        </>
      )}
    </div>
  );
}
