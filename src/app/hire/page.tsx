"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Clock3, Loader2, MapPin, AlertCircle, RefreshCw } from "lucide-react";
import { PassengerPlaceLookup, type PassengerPlace } from "@/components/passenger/PassengerPlaceLookup";
import { SiteNav } from "@/components/site-chrome";
import { MireliLogo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, api, useMe } from "@/lib/client";
import { formatKshMinor } from "@/lib/city-ride-pricing";

type HireQuote = {
  id: string;
  reference: string;
  service: string;
  hireHours: number | null;
  distanceMeters: number;
  distanceChargeMinor: number;
  minimumApplied: boolean;
  driverFareMinor: number;
  accessFeeMinor: number;
  totalMinor: number;
  status: string;
  validUntil: string;
};

type HireBooking = {
  id: string;
  code: string;
  totalMinor: number;
  status: string;
  paymentStatus: string;
  paymentReference: string | null;
  hireHours: number | null;
  pickup: { label: string };
  dropoff: { label: string };
};

const HOUR_OPTIONS = [2, 4, 6, 8, 10, 12];

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Mireli Hire — hourly and full-day chauffeured vehicles.
 *
 * The passenger picks a pickup and destination, the number of hours, gets one
 * upfront price from the approved Hire tariff, and books. Payment, driver
 * assignment and completion run on the shared City Ride rails.
 */
export default function HirePage() {
  const { me, loading: meLoading } = useMe();
  const signedIn = Boolean(me?.passenger && !me.passenger.isGuest);

  const [pickup, setPickup] = useState<PassengerPlace | null>(null);
  const [dropoff, setDropoff] = useState<PassengerPlace | null>(null);
  const [pickupQuery, setPickupQuery] = useState("");
  const [dropoffQuery, setDropoffQuery] = useState("");
  const [hours, setHours] = useState(4);

  const [quote, setQuote] = useState<HireQuote | null>(null);
  const [quoteStatus, setQuoteStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteErrorCode, setQuoteErrorCode] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [booking, setBooking] = useState<HireBooking | null>(null);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [bookingStatus, setBookingStatus] = useState<"idle" | "loading">("idle");
  const idempotencyKey = useRef<string | null>(null);

  const passengerName = name || accountName(me);
  const passengerPhone = phone || me?.passenger?.phone || "";

  const seq = useRef(0);

  const requestQuote = useCallback(async (distanceMeters: number, hireHours: number) => {
    const ticket = ++seq.current;
    setQuoteStatus("loading");
    setQuoteError(null);
    setQuoteErrorCode(null);
    setQuote(null);
    idempotencyKey.current = null;
    try {
      const result = await api<{ quote: HireQuote }>("/api/hire/quote", {
        body: { distanceMeters, hireHours },
      });
      if (ticket !== seq.current) return;
      setQuote(result.quote);
      setQuoteStatus("ready");
    } catch (error) {
      if (ticket !== seq.current) return;
      setQuoteStatus("error");
      setQuoteErrorCode(error instanceof ApiError ? error.code ?? null : null);
      setQuoteError(errorMessage(error, "Hire quoting is temporarily unavailable."));
    }
  }, []);

  // Re-quote whenever both places, hours, or the route change.
  useEffect(() => {
    if (booking) return;
    if (!pickup || !dropoff) return;
    const ticket = ++seq.current;
    let start: number | undefined;
    (async () => {
      try {
        start = window.setTimeout(() => {
          if (ticket === seq.current) setQuoteStatus("loading");
        }, 0);
        const route = await api<{ distanceMeters: number }>("/api/ride-map", {
          body: {
            action: "route",
            origin: { latitude: pickup.lat, longitude: pickup.lng },
            destination: { latitude: dropoff.lat, longitude: dropoff.lng },
          },
          timeoutMs: 15_000,
        });
        if (ticket !== seq.current) return;
        if (!Number.isFinite(route.distanceMeters) || route.distanceMeters <= 0) {
          throw new Error("We couldn't find a road route between those places.");
        }
        await requestQuote(Math.round(route.distanceMeters), hours);
      } catch (error) {
        if (ticket !== seq.current) return;
        setQuoteStatus("error");
        setQuoteError(errorMessage(error, "We couldn't calculate the route right now. Please try again."));
      }
    })();
    return () => {
      if (start !== undefined) window.clearTimeout(start);
    };
  }, [pickup, dropoff, hours, booking, requestQuote]);

  async function confirmBooking() {
    if (!quote) return;
    if (!signedIn) {
      setBookingError("Sign in to confirm this hire.");
      return;
    }
    if (passengerName.trim().length < 2) {
      setBookingError("Enter your full name.");
      return;
    }
    if (!passengerPhone.trim()) {
      setBookingError("Enter the M-Pesa phone number for this hire.");
      return;
    }
    if (new Date(quote.validUntil).getTime() <= Date.now()) {
      setBookingError("This quote has expired. Refresh the price.");
      return;
    }
    setBookingStatus("loading");
    setBookingError(null);
    if (!idempotencyKey.current) {
      idempotencyKey.current = `hire-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const result = await api<{ booking: HireBooking }>(`/api/city-rides/bookings`, {
        body: {
          quoteId: quote.id,
          passengerName: passengerName.trim(),
          passengerPhone: passengerPhone.trim(),
          pickupLabel: pickup?.address ?? "",
          dropoffLabel: dropoff?.address ?? "",
          idempotencyKey: idempotencyKey.current,
        },
      });
      setBooking(result.booking);
      setBookingStatus("idle");
    } catch (error) {
      setBookingStatus("idle");
      setBookingError(errorMessage(error, "Hire booking is temporarily unavailable."));
    }
  }

  const quoteExpired = quote ? new Date(quote.validUntil).getTime() <= Date.now() : false;
  const ready = useMemo(() => Boolean(pickup && dropoff), [pickup, dropoff]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-md items-center gap-3 px-4 py-2.5 sm:max-w-2xl sm:px-6 lg:max-w-4xl">
          <Link href="/" aria-label="Back to home"
            className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground">
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
          <MireliLogo size="sm" />
          <h1 className="text-base font-bold tracking-tight">Mireli Hire</h1>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-8 pt-4 sm:max-w-2xl sm:px-6 lg:max-w-4xl">
        {!meLoading && !signedIn && (
          <p className="mb-3 rounded-2xl border border-primary/20 bg-secondary/60 px-3 py-2.5 text-sm">
            <Link href="/login?next=/hire" className="font-semibold text-primary underline">Sign in</Link> to confirm a hire.
          </p>
        )}

        <section className="rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-5">
          <div className="flex items-center gap-2">
            <Clock3 className="size-4 text-primary" aria-hidden />
            <h2 className="text-base font-bold tracking-tight">Book a chauffeured vehicle by the hour</h2>
          </div>

          <div className="mt-4 space-y-3">
            <div className="space-y-1">
              <Label htmlFor="hire-pickup" className="text-xs">Pickup</Label>
              <Input id="hire-pickup" value={pickup?.address ?? pickupQuery}
                onChange={(event) => { setPickup(null); setPickupQuery(event.target.value); }}
                placeholder="Where should the car pick you up?" autoComplete="off" maxLength={120} className="min-h-11" />
              {!pickup && pickupQuery.trim().length >= 3 && (
                <PassengerPlaceLookup address={pickupQuery} onSelect={(place) => setPickup(place)} />
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="hire-dropoff" className="text-xs">Destination</Label>
              <Input id="hire-dropoff" value={dropoff?.address ?? dropoffQuery}
                onChange={(event) => { setDropoff(null); setDropoffQuery(event.target.value); }}
                placeholder="Where are you going?" autoComplete="off" maxLength={120} className="min-h-11" />
              {!dropoff && dropoffQuery.trim().length >= 3 && (
                <PassengerPlaceLookup address={dropoffQuery} onSelect={(place) => setDropoff(place)} />
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="hire-hours" className="text-xs">Hours</Label>
              <div className="flex flex-wrap gap-2">
                {HOUR_OPTIONS.map((option) => (
                  <button key={option} type="button" onClick={() => setHours(option)}
                    aria-pressed={hours === option}
                    className={`min-h-10 rounded-xl px-3.5 text-sm font-semibold transition-colors ${hours === option ? "bg-primary text-primary-foreground" : "border border-border bg-card text-foreground hover:bg-secondary"}`}>
                    {option} h
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                The approved Hire tariff may set a minimum number of hours; the final price shows that if it applies.
              </p>
            </div>
          </div>

          {ready && quoteStatus === "loading" && (
            <p role="status" className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden /> Working out your price…
            </p>
          )}

          {quoteStatus === "error" && quoteError && (
            <div role="alert" className="mt-4 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
              <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> <span>{quoteError}</span></p>
              {quoteErrorCode === "SERVICE_UNAVAILABLE" && (
                <p className="mt-1.5 text-xs">Mireli Hire is not open for public bookings yet. Nothing has been charged.</p>
              )}
              {quoteErrorCode === "TARIFF_UNAVAILABLE" && (
                <p className="mt-1.5 text-xs">No approved Hire tariff is active right now. Nothing has been charged.</p>
              )}
            </div>
          )}

          {quote && !booking && (
            <div className="mt-4 space-y-3">
              <div className="rounded-2xl bg-muted/70 p-4" role="group" aria-label="Hire price">
                <div className="flex items-center justify-between gap-2 text-base font-extrabold">
                  <span>Total to pay</span>
                  <span className="tabular-nums">{formatKshMinor(quote.totalMinor)}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {quote.hireHours ?? hours} hour{(quote.hireHours ?? hours) === 1 ? "" : "s"} booked
                  {quote.minimumApplied ? " (minimum hours applied)" : ""}
                </p>
              </div>

              {quoteExpired ? (
                <Button type="button" variant="outline" className="min-h-11 rounded-xl"
                  onClick={() => void requestQuote(quote.distanceMeters, hours)}>
                  <RefreshCw className="size-4" aria-hidden /> Refresh price
                </Button>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <Label htmlFor="hire-name" className="text-xs">Name</Label>
                      <Input id="hire-name" value={passengerName} onChange={(event) => setName(event.target.value)} autoComplete="name" maxLength={100} className="min-h-11" />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="hire-phone" className="text-xs">M-Pesa phone</Label>
                      <Input id="hire-phone" value={passengerPhone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" maxLength={20} className="min-h-11" />
                    </div>
                  </div>
                  {bookingError && (
                    <p role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {bookingError}
                    </p>
                  )}
                  <Button type="button" className="min-h-14 w-full justify-between rounded-2xl px-5 text-base font-bold"
                    onClick={() => void confirmBooking()} disabled={bookingStatus === "loading" || !signedIn}>
                    <span className="flex items-center gap-2">
                      {bookingStatus === "loading" && <Loader2 className="size-4 animate-spin" aria-hidden />}
                      Confirm hire
                    </span>
                    <span className="tabular-nums">{formatKshMinor(quote.totalMinor)}</span>
                  </Button>
                </>
              )}
            </div>
          )}

          {booking && (
            <div className="mt-4 space-y-2 rounded-2xl border border-primary/25 bg-secondary/60 p-3.5 text-sm">
              <p className="flex items-center gap-2 font-bold text-primary">
                <MapPin className="size-4" aria-hidden /> Hire {booking.code} reserved
              </p>
              <p className="text-xs text-muted-foreground">
                {booking.hireHours ?? hours} hour{(booking.hireHours ?? hours) === 1 ? "" : "s"} · {formatKshMinor(booking.totalMinor)} ·
                status {booking.status.replace(/_/g, " ")}
              </p>
              <p className="text-xs text-muted-foreground">Pay from the ride screen; your booking is confirmed after M-Pesa verifies.</p>
            </div>
          )}
        </section>
      </main>

      <SiteNav />
    </div>
  );
}

function accountName(me: ReturnType<typeof useMe>["me"]): string {
  return me?.passenger?.name || me?.session?.name || "";
}
