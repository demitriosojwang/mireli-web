"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  Loader2,
  LocateFixed,
  MapPin,
  Pencil,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Star,
  X,
} from "lucide-react";
import { initials } from "@/components/app/profile-chip";
import { MireliLogo } from "@/components/logo";
import PickupMap, { type MapPoint } from "@/components/passenger/PickupMap";
import { CityRideFeatures } from "@/components/passenger/city-ride-features";
import { RollingNumber } from "@/components/app/rolling-number";
import { VehicleOptionCard } from "@/components/passenger/vehicle-option-card";
import { SiteNav } from "@/components/site-chrome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, api, isValidMpesaPhone, useMe } from "@/lib/client";
import { motion } from "framer-motion";
import { rowVariants, STAGGER_MS } from "@/lib/motion";
import { ksh } from "@/lib/format";
import { formatKshMinor, type CityRideFareQuote } from "@/lib/city-ride-pricing";
import { KENYA_MAP_CENTRE, isKenyaCoordinate } from "@/lib/kenya";

export type CityRideInitialRoute = {
  pickupLabel?: string;
  pickupLat?: number;
  pickupLng?: number;
  dropoffLabel?: string;
  dropoffLat?: number;
  dropoffLng?: number;
  /** "executive" switches the quote to the Mireli Executive tariff. */
  service?: "ride" | "executive";
};

type CityRideQuote = {
  id: string;
  reference: string;
  service: string;
  ruleId: string;
  ruleVersion: number;
  currency: string;
  distanceMeters: number;
  distanceChargeMinor: number;
  minimumApplied: boolean;
  driverFareMinor: number;
  accessFeeBeforeRoundingMinor: number;
  accessFeeMinor: number;
  totalMinor: number;
  status: string;
  validUntil: string;
  breakdown: CityRideFareQuote;
};

type CityRideBooking = {
  id: string;
  code: string;
  pickup: { label: string; lat?: number | null; lng?: number | null };
  dropoff: { label: string; lat?: number | null; lng?: number | null };
  distanceMeters: number;
  totalMinor: number;
  currency: string;
  status: string;
  paymentStatus: string;
  paymentReference: string | null;
  paidAt: string | null;
  completedAt: string | null;
  cancelledAt?: string | null;
  driver?: {
    name: string;
    vehicle: string;
    capacity: number;
    plate: string;
    rating: number;
  } | null;
  createdAt: string;
};

type PayResponse = {
  ok: boolean;
  amount?: number;
  amountMinor?: number;
  phone?: string;
  reused?: boolean;
  paymentPending?: boolean;
  message?: string;
  receipt?: string;
  alreadyConfirmed?: boolean;
  status?: string;
};

type PlaceMatch = { id: string; name: string; detail: string; latitude: number; longitude: number };

const money = (minor: number | null | undefined) => ksh(typeof minor === "number" ? Math.round(minor / 100) : null);
const SUPPORT_EMAIL = "mirelisgr001@gmail.com";
const statusLabel: Record<string, string> = {
  awaiting_payment: "Awaiting payment",
  confirmed: "Paid — finding a driver",
  driver_assigned: "Driver assigned",
  in_progress: "On the way",
  completed: "Completed",
  cancelled: "Cancelled",
};

function formatKm(meters: number) {
  const km = meters / 1000;
  return `${km % 1 === 0 ? km.toFixed(0) : km.toFixed(1)} km`;
}

function initialCoords(lat?: number, lng?: number) {
  return typeof lat === "number" && Number.isFinite(lat) && typeof lng === "number" && Number.isFinite(lng)
    ? { lat, lng }
    : null;
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "completed"
      ? "bg-emerald-100 text-emerald-900"
      : status === "in_progress" || status === "driver_assigned"
        ? "bg-secondary text-primary"
        : status === "awaiting_payment"
          ? "bg-amber-100 text-amber-950"
          : status === "cancelled"
            ? "bg-destructive/10 text-destructive"
            : "bg-muted text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${tone}`}>
      {statusLabel[status] ?? status}
    </span>
  );
}

export function CityRideClient({ initial }: { initial?: CityRideInitialRoute }) {
  const { me, loading: meLoading, refresh: refreshMe, error: meError } = useMe();
  const signedIn = Boolean(me?.passenger && !me.passenger.isGuest);
  const account = me?.passenger;

  // Route inputs. The passenger only chooses places; the map service works out
  // the road route and distance, and the price follows automatically.
  const [pickupLabel, setPickupLabel] = useState(initial?.pickupLabel ?? "");
  const [dropoffLabel, setDropoffLabel] = useState(initial?.dropoffLabel ?? "");
  const [pickupCoords, setPickupCoords] = useState(() => initialCoords(initial?.pickupLat, initial?.pickupLng));
  const [dropoffCoords, setDropoffCoords] = useState(() => initialCoords(initial?.dropoffLat, initial?.dropoffLng));
  const [editingEndpoints, setEditingEndpoints] = useState(false);
  const [activeField, setActiveField] = useState<"pickup" | "dropoff" | null>(() =>
    initial?.dropoffLabel && !initialCoords(initial.dropoffLat, initial.dropoffLng) ? "dropoff" : null,
  );
  const [lookupFor, setLookupFor] = useState<"pickup" | "dropoff" | null>(() =>
    initial?.dropoffLabel && !initialCoords(initial.dropoffLat, initial.dropoffLng) ? "dropoff" : null,
  );
  const [lookupMatches, setLookupMatches] = useState<PlaceMatch[]>([]);
  const [lookupStatus, setLookupStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [route, setRoute] = useState<{ distanceMeters: number; durationSeconds: number | null } | null>(null);
  const [routeStatus, setRouteStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [routeError, setRouteError] = useState<string | null>(null);
  const [routeNonce, setRouteNonce] = useState(0);
  // Reserve: a future pickup time turns this into a scheduled private ride.
  const [scheduledFor, setScheduledFor] = useState<string>("");
  const [locateStatus, setLocateStatus] = useState<"idle" | "locating" | "ready" | "error">("idle");
  const [locateNote, setLocateNote] = useState<string | null>(null);
  const lookupSeq = useRef(0);
  const routeSeq = useRef(0);
  const autoLocated = useRef(false);

  // Quote / booking / payment
  const [quote, setQuote] = useState<CityRideQuote | null>(null);
  const [quoteStatus, setQuoteStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteErrorCode, setQuoteErrorCode] = useState<string | null>(null);
  const [passengerNameOverride, setPassengerNameOverride] = useState<string | null>(null);
  const [passengerPhoneOverride, setPassengerPhoneOverride] = useState<string | null>(null);
  const [payPhoneOverride, setPayPhoneOverride] = useState<string | null>(null);
  const passengerName = passengerNameOverride ?? account?.name ?? "";
  const passengerPhone = passengerPhoneOverride ?? account?.phone ?? "";
  const payPhone = payPhoneOverride ?? account?.phone ?? "";
  const [booking, setBooking] = useState<CityRideBooking | null>(null);
  const [bookingStatus, setBookingStatus] = useState<"idle" | "loading" | "error">("idle");
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [payStatus, setPayStatus] = useState<"idle" | "loading" | "verifying">("idle");
  const [payNotice, setPayNotice] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ reference: string; amountMinor: number } | null>(null);
  const [myRides, setMyRides] = useState<CityRideBooking[]>([]);
  const [myRidesStatus, setMyRidesStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const verifyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyAttempts = useRef(0);
  const idempotencyKey = useRef<string | null>(null);
  const myRidesRequest = useRef(0);

  const loadMyRides = useCallback(async (quiet = false) => {
    if (!signedIn) {
      setMyRides([]);
      return;
    }
    const requestId = ++myRidesRequest.current;
    if (!quiet) setMyRidesStatus("loading");
    try {
      const result = await api<{ bookings: CityRideBooking[] }>("/api/city-rides/bookings");
      if (requestId !== myRidesRequest.current) return;
      setMyRides(result.bookings);
      setMyRidesStatus("ready");
      setBooking((current) => {
        if (!current) return current;
        const fresh = result.bookings.find((ride) => ride.id === current.id);
        return fresh ?? current;
      });
    } catch {
      if (requestId === myRidesRequest.current && !quiet) setMyRidesStatus("error");
    }
  }, [signedIn]);

  useEffect(() => {
    const timer = setTimeout(() => { void loadMyRides(); }, 0);
    return () => { clearTimeout(timer); };
  }, [loadMyRides]);

  // Keep the active paid ride status fresh (driver accepted / started / completed).
  const activeRideId = booking?.id ?? null;
  const activeRideStatus = booking?.status ?? null;
  const activeRidePaid = booking?.paymentStatus === "paid";
  useEffect(() => {
    if (!signedIn || !activeRideId || !activeRidePaid) return;
    if (activeRideStatus === "completed" || activeRideStatus === "cancelled") return;
    const timer = setInterval(() => { void loadMyRides(true); }, 6000);
    return () => clearInterval(timer);
  }, [signedIn, activeRideId, activeRidePaid, activeRideStatus, loadMyRides]);

  useEffect(() => () => {
    if (verifyTimer.current) clearTimeout(verifyTimer.current);
  }, []);

  const clearQuote = () => {
    setQuote(null);
    setQuoteStatus("idle");
    setQuoteError(null);
    setQuoteErrorCode(null);
    idempotencyKey.current = null;
  };

  const resetRouteAndQuote = (status: "idle" | "loading") => {
    setRoute(null);
    setRouteStatus(status);
    setRouteError(null);
    setQuote(null);
    setQuoteStatus("idle");
    setQuoteError(null);
    setQuoteErrorCode(null);
    idempotencyKey.current = null;
  };

  const onRouteInputChange = (which: "pickup" | "dropoff", value: string) => {
    if (which === "pickup") {
      setPickupLabel(value);
      setPickupCoords(null);
    } else {
      setDropoffLabel(value);
      setDropoffCoords(null);
    }
    lookupSeq.current += 1;
    routeSeq.current += 1;
    setActiveField(which);
    setLookupFor(which);
    setLookupMatches([]);
    setLookupStatus("idle");
    setLookupError(null);
    setRoute(null);
    setRouteStatus("idle");
    setRouteError(null);
    setQuoteStatus("idle");
    setQuoteError(null);
    setQuoteErrorCode(null);
    if (quote) clearQuote();
  };

  const lookupPlace = useCallback(async (which: "pickup" | "dropoff", rawQuery: string) => {
    const query = rawQuery.trim();
    if (query.length < 3) {
      setLookupError("Type at least 3 characters of a landmark, estate or hotel name.");
      setLookupStatus("error");
      return;
    }
    const seq = ++lookupSeq.current;
    setLookupFor(which);
    setLookupStatus("loading");
    setLookupError(null);
    setLookupMatches([]);
    try {
      const { places } = await api<{ places: PlaceMatch[] }>("/api/ride-map", {
        body: { action: "places", query },
        timeoutMs: 12_000,
      });
      if (seq !== lookupSeq.current) return;
      setLookupMatches(places);
      setLookupStatus(places.length ? "ready" : "error");
      if (!places.length) setLookupError("No nearby match. Try a landmark, estate or hotel name.");
    } catch (error) {
      if (seq !== lookupSeq.current) return;
      setLookupStatus("error");
      setLookupError(errorMessage(error, "Address lookup is unavailable right now. Please try again."));
    }
  }, []);

  // Look places up while the passenger types, so they only ever pick a name.
  useEffect(() => {
    if (booking || !activeField) return;
    const query = activeField === "pickup" ? pickupLabel : dropoffLabel;
    const coords = activeField === "pickup" ? pickupCoords : dropoffCoords;
    const trimmed = query.trim();
    if (coords || trimmed.length < 3 || trimmed === "Current location") return;
    const timer = setTimeout(() => { void lookupPlace(activeField, query); }, 450);
    return () => clearTimeout(timer);
  }, [activeField, pickupLabel, dropoffLabel, pickupCoords, dropoffCoords, booking, lookupPlace]);

  // Like Bolt and Uber, the pickup starts at the passenger's current location
  // when the device allows it. They only have to say where they are going.
  const locateUser = useCallback(() => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setLocateStatus("error");
      setLocateNote("Location isn't available on this device. Enter your pickup instead.");
      return;
    }
    setLocateStatus("locating");
    setLocateNote(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        if (!isKenyaCoordinate(latitude, longitude)) {
          setLocateStatus("error");
          setLocateNote("You're outside Kenya right now. Enter your pickup instead.");
          return;
        }
        lookupSeq.current += 1;
        routeSeq.current += 1;
        setPickupLabel("Current location");
        setPickupCoords({ lat: latitude, lng: longitude });
        resetRouteAndQuote(Boolean(dropoffCoords) ? "loading" : "idle");
        if (dropoffCoords) setEditingEndpoints(false);
        setActiveField(null);
        setLookupFor(null);
        setLookupMatches([]);
        setLookupStatus("idle");
        setLookupError(null);
        setLocateStatus("ready");
        setLocateNote(null);
      },
      () => {
        setLocateStatus("error");
        setLocateNote("We couldn't get your location. Enter your pickup instead.");
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  }, [dropoffCoords]);

  useEffect(() => {
    if (autoLocated.current) return;
    autoLocated.current = true;
    if (pickupCoords) return;
    const timer = setTimeout(() => { locateUser(); }, 0);
    return () => { clearTimeout(timer); };
  }, [locateUser, pickupCoords]);

  function choosePlace(which: "pickup" | "dropoff", place: PlaceMatch) {
    const label = (place.detail ? `${place.name}, ${place.detail}` : place.name).slice(0, 160);
    if (which === "pickup") {
      setPickupLabel(label);
      setPickupCoords({ lat: place.latitude, lng: place.longitude });
      resetRouteAndQuote(Boolean(dropoffCoords) ? "loading" : "idle");
      if (dropoffCoords) setEditingEndpoints(false);
    } else {
      setDropoffLabel(label);
      setDropoffCoords({ lat: place.latitude, lng: place.longitude });
      resetRouteAndQuote(Boolean(pickupCoords) ? "loading" : "idle");
      if (pickupCoords) setEditingEndpoints(false);
    }
    lookupSeq.current += 1;
    setActiveField(null);
    setLookupFor(null);
    setLookupMatches([]);
    setLookupStatus("idle");
    setLookupError(null);
  }

  const requestQuote = useCallback(async (distanceMeters: number, seq: number, scheduledFor?: string | null) => {
    setQuoteStatus("loading");
    setQuoteError(null);
    setQuoteErrorCode(null);
    setQuote(null);
    idempotencyKey.current = null;
    try {
      const result = await api<{ quote: CityRideQuote }>("/api/city-rides/quote", {
        body: {
          distanceMeters,
          ...(scheduledFor ? { service: "reserve", scheduledFor } : {}),
          ...(!scheduledFor && initial?.service === "executive" ? { service: "executive" } : {}),
        },
      });
      if (seq !== routeSeq.current) return;
      setQuote(result.quote);
      setQuoteStatus("ready");
    } catch (error) {
      if (seq !== routeSeq.current) return;
      setQuoteStatus("error");
      setQuoteErrorCode(error instanceof ApiError ? error.code ?? null : null);
      setQuoteError(errorMessage(error, "City Ride quoting is temporarily unavailable."));
    }
  }, []);

  // When both places are chosen the map service calculates the road route and
  // the approved tariff turns that distance into one clear price.
  useEffect(() => {
    if (booking) return;
    if (!pickupCoords || !dropoffCoords) return;
    const seq = ++routeSeq.current;
    (async () => {
      try {
        const result = await api<{ distanceMeters: number; durationSeconds?: number }>("/api/ride-map", {
          body: {
            action: "route",
            origin: { latitude: pickupCoords.lat, longitude: pickupCoords.lng },
            destination: { latitude: dropoffCoords.lat, longitude: dropoffCoords.lng },
          },
          timeoutMs: 15_000,
        });
        if (seq !== routeSeq.current) return;
        if (!Number.isFinite(result.distanceMeters) || result.distanceMeters <= 0) throw new Error("No road route was found.");
        const next = {
          distanceMeters: Math.round(result.distanceMeters),
          durationSeconds: typeof result.durationSeconds === "number" && Number.isFinite(result.durationSeconds)
            ? result.durationSeconds
            : null,
        };
        setRoute(next);
        setRouteStatus("ready");
        await requestQuote(next.distanceMeters, seq, scheduledFor || null);
      } catch (error) {
        if (seq !== routeSeq.current) return;
        setRouteStatus("error");
        setRouteError(errorMessage(error, "We couldn't calculate the route right now. Please try again."));
      }
    })();
    return () => { routeSeq.current += 1; };
  }, [pickupCoords, dropoffCoords, booking, routeNonce, requestQuote, scheduledFor]);

  async function confirmBooking() {
    if (!quote) return;
    if (!signedIn) {
      setBookingError("Sign in to confirm this City Ride.");
      return;
    }
    const name = passengerName.trim();
    const phone = passengerPhone.trim();
    if (name.length < 2) {
      setBookingError("Enter the passenger's full name.");
      return;
    }
    if (!isValidMpesaPhone(phone)) {
      setBookingError("Enter a valid M-Pesa number (07XX or 2547XX).");
      return;
    }
    const quoteExpired = new Date(quote.validUntil).getTime() <= Date.now();
    if (quoteExpired) {
      setBookingError("This quote has expired. Request a fresh quote.");
      return;
    }
    setBookingStatus("loading");
    setBookingError(null);
    setPayError(null);
    setPayNotice(null);
    setReceipt(null);
    if (!idempotencyKey.current) {
      idempotencyKey.current = typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `cr-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    }
    try {
      const result = await api<{ booking: CityRideBooking }>("/api/city-rides/bookings", {
        body: {
          quoteId: quote.id,
          passengerName: name,
          passengerPhone: phone,
          pickupLabel: pickupLabel.trim(),
          dropoffLabel: dropoffLabel.trim(),
          ...(pickupCoords ? { pickupLat: pickupCoords.lat, pickupLng: pickupCoords.lng } : {}),
          ...(dropoffCoords ? { dropoffLat: dropoffCoords.lat, dropoffLng: dropoffCoords.lng } : {}),
          ...(scheduledFor ? { scheduledFor } : {}),
          idempotencyKey: idempotencyKey.current,
        },
      });
      setBooking(result.booking);
      setBookingStatus("idle");
      setLookupMatches([]);
      setLookupStatus("idle");
      setActiveField(null);
      setQuote(null);
      setQuoteStatus("idle");
      setPayPhoneOverride((current) => current ?? phone);
      void loadMyRides(true);
      if (result.booking.paymentStatus === "paid") {
        setReceipt({ reference: result.booking.paymentReference || result.booking.code, amountMinor: result.booking.totalMinor });
      }
    } catch (error) {
      setBookingStatus("error");
      const code = error instanceof ApiError ? error.code : null;
      if (code === "QUOTE_EXPIRED" || code === "QUOTE_ALREADY_USED" || code === "TARIFF_CHANGED") {
        setBookingError(`${errorMessage(error, "This quote is no longer valid.")} Request a new quote to see the current fare.`);
        setQuote(null);
        setQuoteStatus("idle");
        idempotencyKey.current = null;
      } else if (code === "UNAUTHENTICATED") {
        setBookingError("Your session expired. Sign in again to confirm this City Ride.");
        void refreshMe();
      } else {
        setBookingError(errorMessage(error, "City Ride booking is temporarily unavailable."));
      }
    }
  }

  async function verifyPayment(rideId: string, quiet = false) {
    if (!quiet) setPayStatus("verifying");
    setPayError(null);
    try {
      const result = await api<PayResponse>(`/api/city-rides/bookings/${rideId}`, {
        body: { action: "verify" },
      });
      if (result.ok) {
        if (verifyTimer.current) { clearTimeout(verifyTimer.current); verifyTimer.current = null; }
        setPayStatus("idle");
        setPayNotice(null);
        if (result.receipt) setReceipt({ reference: result.receipt, amountMinor: result.amountMinor ?? 0 });
        setBooking((current) => current ? {
          ...current,
          paymentStatus: "paid",
          paymentReference: result.receipt ?? current.paymentReference,
          status: result.status && result.status !== "confirmed" ? result.status : "confirmed",
          paidAt: current.paidAt ?? new Date().toISOString(),
        } : current);
        void loadMyRides(true);
        return true;
      }
      setPayStatus("idle");
      return false;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      if (code === "PAYMENT_PENDING" && quiet) {
        // Still waiting for the passenger to enter their M-Pesa PIN.
        verifyAttempts.current += 1;
        if (verifyAttempts.current <= 24) {
          verifyTimer.current = setTimeout(() => { void verifyPayment(rideId, true); }, 4000);
          if (!payNotice) setPayNotice(errorMessage(error, "Waiting for M-Pesa confirmation…"));
          return false;
        }
      }
      if (quiet) {
        setPayStatus("idle");
        setPayNotice(errorMessage(error, "We could not confirm the payment yet. Tap “I've paid — verify”."));
        return false;
      }
      setPayStatus("idle");
      if (code === "PAYMENT_FAILED") {
        setPayError(errorMessage(error, "The M-Pesa prompt was not completed."));
      } else {
        setPayError(errorMessage(error, "We could not confirm the payment yet. If you completed the prompt, try verify again."));
      }
      return false;
    }
  }

  async function pay() {
    if (!booking) return;
    const phone = payPhone.trim();
    if (!isValidMpesaPhone(phone)) {
      setPayError("Enter a valid M-Pesa number (07XX or 2547XX).");
      return;
    }
    if (verifyTimer.current) { clearTimeout(verifyTimer.current); verifyTimer.current = null; }
    setPayStatus("loading");
    setPayError(null);
    setPayNotice(null);
    try {
      const result = await api<PayResponse>(`/api/city-rides/bookings/${booking.id}`, {
        body: { action: "pay", phone },
      });
      if (result.ok) {
        setBooking((current) => current ? { ...current, paymentStatus: "unpaid" } : current);
        setPayStatus("idle");
        if (result.paymentPending) {
          setPayNotice(result.message || "M-Pesa is still processing this request. Do not pay again; verify shortly.");
        } else {
          setPayNotice(`Check your phone (${result.phone ?? phone}) and enter your M-Pesa PIN to pay ${money(result.amount ?? booking.totalMinor)}. We will check automatically.`);
        }
        verifyAttempts.current = 0;
        verifyTimer.current = setTimeout(() => { void verifyPayment(booking.id, true); }, 4500);
      } else {
        setPayStatus("idle");
        setPayError("M-Pesa did not accept the payment request. Try again.");
      }
    } catch (error) {
      setPayStatus("idle");
      const code = error instanceof ApiError ? error.code : null;
      setPayError(
        code === "BOOKING_NOT_PAYABLE"
          ? "This booking is no longer awaiting payment. Check your rides below."
          : errorMessage(error, "Could not start the M-Pesa prompt. Try again."),
      );
      void loadMyRides(true);
    }
  }

  function selectRide(ride: CityRideBooking) {
    if (verifyTimer.current) { clearTimeout(verifyTimer.current); verifyTimer.current = null; }
    setBooking(ride);
    setPayError(null);
    setPayNotice(null);
    setBookingError(null);
    setEditingEndpoints(false);
    setPayPhoneOverride((current) => current ?? account?.phone ?? "");
    if (ride.paymentStatus === "paid") {
      setReceipt(ride.paymentReference ? { reference: ride.paymentReference, amountMinor: ride.totalMinor } : null);
    } else {
      setReceipt(null);
    }
  }

  function resetFlow() {
    if (verifyTimer.current) { clearTimeout(verifyTimer.current); verifyTimer.current = null; }
    setBooking(null);
    setReceipt(null);
    setPayNotice(null);
    setPayError(null);
    setBookingError(null);
    setQuote(null);
    setQuoteStatus("idle");
    idempotencyKey.current = null;
    setPickupLabel("");
    setDropoffLabel("");
    setPickupCoords(null);
    setDropoffCoords(null);
    resetRouteAndQuote("idle");
    setEditingEndpoints(true);
    setActiveField(null);
    setLookupFor(null);
    setLookupMatches([]);
    setLookupStatus("idle");
    setLookupError(null);
    void loadMyRides(true);
  }

  const bookingPaid = booking?.paymentStatus === "paid";
  const quoteExpired = quote ? new Date(quote.validUntil).getTime() <= Date.now() : false;
  const canLookup = lookupFor && lookupStatus !== "loading";
  const showEndpointEditor = !booking && (editingEndpoints || !pickupCoords || !dropoffCoords);
  const distanceMeters = booking ? booking.distanceMeters : route?.distanceMeters ?? null;
  const routeDurationMinutes = !booking && route?.durationSeconds ? Math.max(1, Math.round(route.durationSeconds / 60)) : null;

  const mapPickupPoint = useMemo<MapPoint | null>(() => {
    const coords = booking?.pickup.lat != null && booking.pickup.lng != null
      ? { lat: booking.pickup.lat, lng: booking.pickup.lng }
      : pickupCoords;
    if (!coords) return null;
    return { id: "pickup", name: (booking?.pickup.label ?? pickupLabel) || "Pickup", lat: coords.lat, lng: coords.lng };
  }, [booking, pickupCoords, pickupLabel]);
  const mapDropoffPoint = useMemo<MapPoint | null>(() => {
    const coords = booking?.dropoff.lat != null && booking.dropoff.lng != null
      ? { lat: booking.dropoff.lat, lng: booking.dropoff.lng }
      : dropoffCoords;
    if (!coords) return null;
    return { id: "dropoff", name: (booking?.dropoff.label ?? dropoffLabel) || "Destination", lat: coords.lat, lng: coords.lng };
  }, [booking, dropoffCoords, dropoffLabel]);
  const mapStops = useMemo<MapPoint[]>(() => (mapDropoffPoint ? [mapDropoffPoint] : []), [mapDropoffPoint]);
  const mapInitialCentre = useMemo(() => {
    const point = mapPickupPoint ?? mapDropoffPoint;
    return point
      ? { lat: point.lat, lng: point.lng }
      : { lat: KENYA_MAP_CENTRE.latitude, lng: KENYA_MAP_CENTRE.longitude };
  }, [mapPickupPoint, mapDropoffPoint]);

  return (
    <div className="flex min-h-dvh flex-col bg-background" data-mireli-ride>
      <header
        className="sticky top-0 z-30 border-b border-border/60 bg-background/90 backdrop-blur-md supports-[backdrop-filter]:bg-background/75"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <div className="relative mx-auto flex w-full max-w-md items-center justify-between gap-2 px-4 py-3 sm:max-w-2xl sm:px-6 lg:max-w-6xl">
          <Link
            href="/"
            aria-label="Back to home"
            className="grid size-10 shrink-0 place-items-center rounded-full border border-border bg-card text-foreground transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </Link>
          <div className="pointer-events-none absolute inset-x-14 flex items-center justify-center gap-2">
            <MireliLogo size="sm" showWordmark={false} />
            <div className="min-w-0 text-start leading-tight">
              <h1 className="truncate text-base font-bold tracking-tight">Choose your ride</h1>
              <p className="truncate text-[11px] text-muted-foreground">Mireli Ride · upfront price</p>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-6 pt-3 sm:max-w-2xl sm:px-6 lg:max-w-6xl">
        {meError && (
          <p role="alert" className="mb-3 flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {meError}
          </p>
        )}

        <div className="grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
          <section
            aria-label="City ride map"
            className="ride-map-frame relative overflow-hidden rounded-t-3xl border border-b-0 border-border bg-secondary sm:rounded-3xl sm:border-b lg:sticky lg:top-20"
          >
            <div className="h-[38dvh] min-h-[260px] lg:h-[min(74dvh,44rem)]">
              <PickupMap
                caption="City ride map"
                detail="Route between your pickup and destination"
                initialCentre={mapInitialCentre}
                stops={mapStops}
                selectedStopId={mapDropoffPoint ? mapDropoffPoint.id : null}
                routeOrigin={mapPickupPoint ?? undefined}
                fitStops
                showLocation={false}
                showOriginMarker={Boolean(mapPickupPoint)}
                showDrivingDirections={Boolean(mapPickupPoint)}
                autoRoute={Boolean(mapPickupPoint && mapDropoffPoint)}
              />
            </div>
            {!booking && !showEndpointEditor && (
              <div className="absolute inset-x-3 top-3 z-10">
                <div className="flex items-center gap-2 rounded-2xl border border-border bg-card/95 p-1 pl-3 shadow-lg backdrop-blur">
                  <div className="min-w-0 flex-1 space-y-1.5 py-1.5">
                    <p className="flex items-center gap-2.5 text-sm font-semibold">
                      <span className="size-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
                      <span className="truncate">{pickupLabel || "Pickup"}</span>
                    </p>
                    <p className="flex items-center gap-2.5 text-sm font-semibold">
                      <span className="size-2.5 shrink-0 rounded-[3px] bg-secondary-foreground" aria-hidden />
                      <span className="truncate">{dropoffLabel || "Destination"}</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingEndpoints(true)}
                    className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-card text-foreground transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    aria-label="Edit pickup and destination"
                  >
                    <Pencil className="size-4" aria-hidden />
                  </button>
                </div>
              </div>
            )}
          </section>

          <section
            aria-labelledby="city-ride-sheet-title"
            className="relative z-10 -mt-5 rounded-3xl border border-border bg-card p-4 shadow-[0_-8px_28px_-12px_rgba(22,77,62,0.28)] sm:p-5 lg:mt-0"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="city-ride-sheet-title" className="text-lg font-extrabold tracking-tight">
                {booking ? "Your ride" : "Your city ride"}
              </h2>
              {distanceMeters != null && distanceMeters > 0 ? (
                <span className="rounded-full bg-secondary px-2.5 py-1 text-[11px] font-semibold text-secondary-foreground">
                  {formatKm(distanceMeters)}
                  {routeDurationMinutes ? ` · ${routeDurationMinutes} min` : ""}
                </span>
              ) : null}
            </div>

            {!signedIn && !meLoading && !booking && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/20 bg-secondary/60 px-3 py-2.5 text-sm">
                <span className="font-medium">Sign in to confirm and pay.</span>
                <Button asChild size="sm" className="min-h-10 rounded-xl">
                  <Link href="/login?next=/ride">Sign in</Link>
                </Button>
              </div>
            )}

            {showEndpointEditor && (
              <div className="mt-3 space-y-3">
                <p className="text-xs text-muted-foreground">
                  {pickupCoords
                    ? "Choose your destination from the suggestions. We work out the route and show your price."
                    : "Tell us where you're starting and where you're going. Pick from the suggestions and we work out the route and your price automatically."}
                </p>
                <div className="rounded-2xl border border-border bg-card p-3">
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <span className="size-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
                      <Label htmlFor="cr-pickup" className="sr-only">
                        Pickup
                      </Label>
                      <Input
                        id="cr-pickup"
                        value={pickupLabel}
                        onChange={(event) => onRouteInputChange("pickup", event.target.value)}
                        placeholder="Pickup point"
                        autoComplete="off"
                        maxLength={200}
                        className="min-h-11 flex-1 border-0 bg-transparent px-1 text-base font-medium shadow-none focus-visible:ring-0"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-10 shrink-0 rounded-xl"
                        aria-label="Use my current location as pickup"
                        onClick={locateUser}
                        disabled={locateStatus === "locating"}
                      >
                        {locateStatus === "locating" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LocateFixed className="size-4" aria-hidden />}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-10 shrink-0 rounded-xl"
                        aria-label="Find pickup on map"
                        onClick={() => void lookupPlace("pickup", pickupLabel)}
                        disabled={pickupLabel.trim().length < 3 || lookupStatus === "loading"}
                      >
                        <Search className="size-4" aria-hidden />
                      </Button>
                    </div>
                    {pickupCoords && (
                      <p className="pl-[18px] text-[11px] font-medium text-primary">{pickupLabel === "Current location" ? "Using your current location" : "Location confirmed"}</p>
                    )}
                    {locateStatus === "locating" && !pickupCoords && (
                      <p role="status" className="pl-[18px] text-[11px] text-muted-foreground">Finding your current location…</p>
                    )}
                    {locateNote && <p role="status" className="pl-[18px] text-[11px] text-muted-foreground">{locateNote}</p>}
                  </div>
                  <div className="my-2.5 h-px bg-border" aria-hidden />
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="size-2.5 shrink-0 rounded-[3px] bg-secondary-foreground" aria-hidden />
                      <Label htmlFor="cr-dropoff" className="sr-only">
                        Drop-off
                      </Label>
                      <Input
                        id="cr-dropoff"
                        value={dropoffLabel}
                        onChange={(event) => onRouteInputChange("dropoff", event.target.value)}
                        placeholder="Where to?"
                        autoComplete="off"
                        maxLength={200}
                        className="min-h-11 flex-1 border-0 bg-transparent px-1 text-base font-medium shadow-none focus-visible:ring-0"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        className="size-10 shrink-0 rounded-xl"
                        aria-label="Find drop-off on map"
                        onClick={() => void lookupPlace("dropoff", dropoffLabel)}
                        disabled={dropoffLabel.trim().length < 3 || lookupStatus === "loading"}
                      >
                        <Search className="size-4" aria-hidden />
                      </Button>
                    </div>
                    {dropoffCoords && <p className="pl-[18px] text-[11px] font-medium text-primary">Location confirmed</p>}
                  </div>
                </div>

                {lookupStatus === "loading" && (
                  <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" aria-hidden /> Searching places across Kenya…</p>
                )}
                {lookupStatus === "error" && lookupError && (
                  <p role="alert" className="text-xs text-muted-foreground">{lookupError}</p>
                )}
                {lookupStatus === "ready" && lookupMatches.length > 0 && canLookup && lookupFor && (
                  <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border" aria-label={`${lookupFor === "pickup" ? "Pickup" : "Drop-off"} matches`}>
                    {lookupMatches.map((place) => (
                      <li key={place.id}>
                        <button
                          type="button"
                          className="flex min-h-12 w-full items-start gap-2.5 px-4 py-2.5 text-start text-sm transition-colors hover:bg-secondary/60"
                          onClick={() => choosePlace(lookupFor, place)}
                        >
                          <MapPin className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                          <span className="min-w-0">
                            <span className="block truncate font-semibold">{place.name}</span>
                            {place.detail && <span className="block truncate text-xs text-muted-foreground">{place.detail}</span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {editingEndpoints && pickupCoords && dropoffCoords && (
                  <button
                    type="button"
                    onClick={() => setEditingEndpoints(false)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-xl px-1 text-sm font-semibold text-primary hover:underline"
                  >
                    <X className="size-4" aria-hidden /> Keep these places
                  </button>
                )}
              </div>
            )}

            {!booking && pickupCoords && dropoffCoords && routeStatus === "loading" && (
              <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Finding the best route…
              </p>
            )}

            {!booking && routeStatus === "error" && (
              <div role="alert" className="mt-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> <span>{routeError ?? "We couldn't calculate the route right now. Please try again."}</span></p>
                <Button type="button" variant="outline" size="sm" className="mt-2 min-h-10 rounded-xl" onClick={() => { resetRouteAndQuote("loading"); setRouteNonce((value) => value + 1); }}>
                  <RefreshCw className="size-4" aria-hidden /> Try again
                </Button>
              </div>
            )}

            {!booking && routeStatus === "ready" && quoteStatus === "loading" && (
              <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" aria-hidden /> Working out your price…
              </p>
            )}

            {!booking && quoteStatus === "error" && quoteError && (
              <div role="alert" className="mt-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> <span>{quoteError}</span></p>
                {quoteErrorCode === "SERVICE_UNAVAILABLE" && (
                  <p className="mt-1.5 text-xs">
                    {scheduledFor ? "Mireli Reserve" : "Mireli Ride"} is not open for public bookings yet in this area. Nothing has been charged.
                  </p>
                )}
                {quoteErrorCode === "TARIFF_UNAVAILABLE" && (
                  <p className="mt-1.5 text-xs">No approved City Ride tariff is active right now. Nothing has been charged.</p>
                )}
              </div>
            )}

            {!booking && pickupCoords && dropoffCoords && (routeStatus === "ready" || quoteStatus === "ready") && (
              <div className="mt-4 space-y-1.5">
                <Label htmlFor="cr-schedule" className="text-xs font-semibold">
                  Pickup time <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id="cr-schedule"
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={(event) => setScheduledFor(event.target.value)}
                  min={new Date(Date.now() + 30 * 60_000).toISOString().slice(0, 16)}
                  max={new Date(Date.now() + 90 * 24 * 60 * 60_000).toISOString().slice(0, 16)}
                  className="min-h-11"
                />
                <p className="text-[11px] text-muted-foreground">
                  Leave empty to ride now. Choose a later time to reserve a scheduled private ride.
                </p>
              </div>
            )}

            {quote && !booking && (
              <div className="mt-4 space-y-3">
                <VehicleOptionCard
                  category="car"
                  name={scheduledFor ? "Reserved private ride" : initial?.service === "executive" ? "Mireli Executive" : "Private city ride"}
                  selected
                  meta={scheduledFor
                    ? `Pickup ${new Date(scheduledFor).toLocaleString("en-KE", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}`
                    : routeDurationMinutes ? `About ${routeDurationMinutes} min · door to door` : "Door to door · one upfront price"}
                  detail="Upfront price · pay by M-Pesa"
                  price={money(quote.totalMinor)}
                  priceNote="upfront"
                  className="rounded-2xl bg-secondary/60"
                />

                <div className="rounded-2xl bg-muted/70 p-4" role="group" aria-label="Fare breakdown">
                  <h3 className="text-sm font-bold">Fare breakdown</h3>
                  <div className="mt-2 space-y-1.5 text-sm [font-variant-numeric:tabular-nums]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Driver fare</span>
                      <span className="font-medium">{formatKshMinor(quote.driverFareMinor)}</span>
                    </div>
                    {quote.minimumApplied ? (
                      <p className="text-[11px] text-muted-foreground">Minimum driver fare applied.</p>
                    ) : null}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">Mireli access fee</span>
                      <span className="font-medium">{formatKshMinor(quote.accessFeeMinor)}</span>
                    </div>
                    {quote.breakdown.minimumAccessFeeApplied ? (
                      <p className="text-[11px] text-muted-foreground">Minimum access fee applied.</p>
                    ) : null}
                    <div className="mt-1 flex items-center justify-between gap-2 border-t border-border pt-2 text-base font-extrabold">
                      <span>Total passenger pays</span>
                      <RollingNumber value={quote.totalMinor / 100} format={(n) => formatKshMinor(Math.round(n * 100))} className="tabular-nums" />
                    </div>
                  </div>
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Clock3 className="size-3.5" aria-hidden />
                    {quoteExpired ? "Your price has expired." : `Price held until ${new Date(quote.validUntil).toLocaleTimeString("en-KE", { hour: "2-digit", minute: "2-digit", hour12: false })}`}
                  </p>
                </div>

                {quoteExpired ? (
                  <Button type="button" variant="outline" size="sm" className="min-h-11 rounded-xl" onClick={() => { resetRouteAndQuote("loading"); setRouteNonce((value) => value + 1); }}>
                    <RefreshCw className="size-4" aria-hidden /> Refresh price
                  </Button>
                ) : signedIn ? (
                  <>
                    <div className="space-y-2.5">
                      <h3 className="text-sm font-bold">Passenger details</h3>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="space-y-1">
                          <Label htmlFor="cr-name" className="text-xs">Name</Label>
                          <Input id="cr-name" value={passengerName} onChange={(event) => setPassengerNameOverride(event.target.value)} autoComplete="name" maxLength={100} className="min-h-11" />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="cr-phone" className="text-xs">M-Pesa phone</Label>
                          <Input id="cr-phone" value={passengerPhone} onChange={(event) => setPassengerPhoneOverride(event.target.value)} inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" maxLength={20} className="min-h-11" />
                        </div>
                      </div>
                      {bookingError && (
                        <p role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {bookingError}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground" aria-hidden>
                        <Smartphone className="size-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold">M-Pesa</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {passengerPhone.trim() ? `Prompt sent to ${passengerPhone.trim()}` : "Prompt sent to your phone"}
                        </span>
                      </span>
                      <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden />
                    </div>

                    <Button
                      type="button"
                      className="min-h-14 w-full justify-between rounded-2xl px-5 text-base font-bold"
                      onClick={() => void confirmBooking()}
                      disabled={bookingStatus === "loading"}
                    >
                      <span className="flex items-center gap-2">
                        {bookingStatus === "loading" && <Loader2 className="size-4 animate-spin" aria-hidden />}
                        Confirm ride
                      </span>
                      <span className="tabular-nums">{money(quote.totalMinor)}</span>
                    </Button>
                    <p className="text-center text-[11px] text-muted-foreground">
                      Your price is shown before you pay. A verified driver is matched only after M-Pesa confirms.
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">Sign in above to confirm this ride. Nothing has been charged.</p>
                )}
              </div>
            )}

            {booking && (
              <div className="mt-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">Booking code</p>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold">{booking.code}</span>
                    <StatusPill status={booking.status} />
                  </div>
                </div>

                <div className="rounded-2xl bg-muted/70 p-3.5 text-sm">
                  <p className="flex items-start gap-2.5">
                    <span className="mt-1.5 size-2.5 shrink-0 rounded-full bg-primary" aria-hidden />
                    <span className="min-w-0"><span className="block text-[11px] text-muted-foreground">Pickup</span><span className="block font-semibold">{booking.pickup.label}</span></span>
                  </p>
                  <div className="my-2 ml-1 h-3 border-l-2 border-dashed border-border" aria-hidden />
                  <p className="flex items-start gap-2.5">
                    <span className="mt-1.5 size-2.5 shrink-0 rounded-[3px] bg-secondary-foreground" aria-hidden />
                    <span className="min-w-0"><span className="block text-[11px] text-muted-foreground">Destination</span><span className="block font-semibold">{booking.dropoff.label}</span></span>
                  </p>
                  <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-border pt-2.5">
                    <span className="text-muted-foreground">Total {bookingPaid ? "paid" : "to pay"}</span>
                    <span className="text-lg font-extrabold tabular-nums">{money(booking.totalMinor)}</span>
                  </div>
                </div>

                {!bookingPaid && (
                  <div className="space-y-3">
                    <h3 className="flex items-center gap-2 text-sm font-bold"><Smartphone className="size-4 text-primary" aria-hidden /> Pay with M-Pesa</h3>
                    <div className="space-y-1">
                      <Label htmlFor="cr-pay-phone" className="text-xs">M-Pesa number</Label>
                      <Input id="cr-pay-phone" value={payPhone} onChange={(event) => setPayPhoneOverride(event.target.value)} inputMode="tel" autoComplete="tel" placeholder="07XX XXX XXX" maxLength={20} className="min-h-11" />
                    </div>
                    {payNotice && (
                      <p role="status" aria-live="polite" className="flex items-start gap-2 rounded-2xl border border-primary/25 bg-secondary/60 px-3 py-2 text-sm text-foreground">
                        {payStatus === "verifying" ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden /> : <Smartphone className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />}
                        <span>{payNotice}</span>
                      </p>
                    )}
                    {payError && (
                      <p role="alert" className="flex items-start gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                        <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> {payError}
                      </p>
                    )}
                    <Button type="button" className="min-h-14 w-full justify-between rounded-2xl px-5 text-base font-bold" onClick={() => void pay()} disabled={payStatus !== "idle"}>
                      <span className="flex items-center gap-2">
                        {payStatus === "loading" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Smartphone className="size-4" aria-hidden />}
                        Pay with M-Pesa
                      </span>
                      <span className="tabular-nums">{money(booking.totalMinor)}</span>
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11 w-full rounded-2xl" onClick={() => void verifyPayment(booking.id)} disabled={payStatus !== "idle"}>
                      {payStatus === "verifying" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
                      I&apos;ve paid — verify
                    </Button>
                    <p className="text-center text-[11px] text-muted-foreground">
                      An M-Pesa prompt is sent to your phone. Your booking is confirmed only after the payment is verified against the exact amount. Never send money to a personal number.
                    </p>
                  </div>
                )}

                {bookingPaid && booking.status === "cancelled" && (
                  <p role="status" className="rounded-2xl border border-destructive/30 bg-destructive/5 p-3.5 text-sm text-destructive">
                    This ride was cancelled. Contact support if you paid and need help with your M-Pesa payment.
                  </p>
                )}

                {bookingPaid && booking.status !== "cancelled" && (
                  <div className="space-y-3">
                    <div className="flex items-start gap-2.5 rounded-2xl border border-primary/25 bg-secondary/60 px-3 py-2.5 text-sm">
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                      <div>
                        <p className="font-bold">Payment verified · {money(booking.totalMinor)}</p>
                        <p className="text-xs text-muted-foreground">M-Pesa receipt: <span className="font-mono font-semibold text-foreground">{booking.paymentReference ?? receipt?.reference ?? "—"}</span></p>
                      </div>
                    </div>

                    {booking.driver && (
                      <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3">
                        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground" aria-hidden>
                          {initials(booking.driver.name || "M")}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold">{booking.driver.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {booking.driver.vehicle}{booking.driver.capacity ? ` · ${booking.driver.capacity} seats` : ""}
                          </span>
                          <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold">
                            <Star className="size-3 fill-amber-400 text-amber-400" aria-hidden /> {booking.driver.rating.toFixed(1)} rating
                          </span>
                        </span>
                        <span
                          aria-label={`Number plate ${booking.driver.plate}`}
                          className="shrink-0 rounded-lg bg-secondary px-2.5 py-1.5 font-mono text-sm font-bold tracking-wider text-secondary-foreground"
                        >
                          {booking.driver.plate}
                        </span>
                      </div>
                    )}

                    {booking.status === "confirmed" && (
                      <div className="rounded-2xl bg-muted/70 p-3.5">
                        <div className="flex items-center gap-2">
                          <span className="relative flex size-2.5" aria-hidden>
                            <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/60" />
                            <span className="relative inline-flex size-2.5 rounded-full bg-primary" />
                          </span>
                          <p className="text-xs font-semibold text-primary">Looking for a nearby driver</p>
                        </div>
                        <p className="mt-1.5 text-lg font-extrabold tracking-tight">Your ride is paid</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          We&apos;re matching you with a verified driver. You can close this page and check Trips — driver details show here as soon as one accepts.
                        </p>
                      </div>
                    )}
                    {booking.status === "driver_assigned" && (
                      <div className="rounded-2xl bg-muted/70 p-3.5">
                        <p className="text-xs font-semibold text-primary">Driver en route</p>
                        <p className="mt-1 text-lg font-extrabold tracking-tight">Your driver is on the way</p>
                        <p className="mt-1 text-sm text-muted-foreground">Wait at {booking.pickup.label}. Your driver will meet you there.</p>
                      </div>
                    )}
                    {booking.status === "in_progress" && (
                      <div className="rounded-2xl bg-muted/70 p-3.5">
                        <p className="text-xs font-semibold text-primary">On the way</p>
                        <p className="mt-1 text-lg font-extrabold tracking-tight">Heading to {booking.dropoff.label}</p>
                        <p className="mt-1 text-sm text-muted-foreground">Enjoy your trip. Your fare is already paid.</p>
                      </div>
                    )}
                    {booking.status === "completed" && (
                      <p className="flex items-center gap-2 rounded-2xl bg-secondary/60 p-3.5 text-sm font-semibold text-primary"><CheckCircle2 className="size-4" aria-hidden /> Trip completed{booking.completedAt ? ` · ${new Date(booking.completedAt).toLocaleString("en-KE")}` : ""}</p>
                    )}
                    <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
                      <QrCode className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Show booking code {booking.code} to your driver if asked.
                    </p>
                    <CityRideFeatures
                      bookingId={booking.id}
                      status={booking.status}
                      onChanged={() => void loadMyRides(true)}
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  {(booking.status === "completed" || booking.status === "cancelled") && (
                    <Button type="button" className="min-h-11 rounded-xl" onClick={resetFlow}>Book another ride</Button>
                  )}
                  <Button type="button" variant="outline" className="min-h-11 rounded-xl" onClick={() => void loadMyRides(true)}>
                    <RefreshCw className="size-4" aria-hidden /> Refresh status
                  </Button>
                  <a
                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`City Ride ${booking.code}`)}`}
                    className="inline-flex min-h-11 items-center rounded-xl px-2 text-sm font-semibold text-primary hover:underline"
                  >
                    Get help
                  </a>
                </div>
              </div>
            )}

            {!booking && !showEndpointEditor && !quote && routeStatus === "idle" && quoteStatus === "idle" && (
              <p className="mt-2 text-xs text-muted-foreground">Choose your pickup and destination to see your route and fare.</p>
            )}
          </section>
        </div>

        {signedIn && (
          <section aria-labelledby="cr-rides-title" className="mt-4 rounded-3xl border border-border bg-card p-4 shadow-sm sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 id="cr-rides-title" className="text-base font-bold tracking-tight">My City Rides</h2>
              <Button type="button" variant="ghost" size="sm" className="min-h-9 rounded-xl" onClick={() => void loadMyRides()} disabled={myRidesStatus === "loading"}>
                {myRidesStatus === "loading" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <RefreshCw className="size-4" aria-hidden />}
                Refresh
              </Button>
            </div>
            {myRidesStatus === "loading" && myRides.length === 0 && (
              <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden /> Loading your City Rides…</p>
            )}
            {myRidesStatus === "error" && myRides.length === 0 && (
              <p role="alert" className="mt-3 text-sm text-muted-foreground">We couldn&apos;t load your City Rides. <button type="button" className="font-medium text-primary underline" onClick={() => void loadMyRides()}>Try again</button></p>
            )}
            {myRidesStatus !== "loading" && myRidesStatus !== "error" && myRides.length === 0 && (
              <p className="mt-3 text-sm text-muted-foreground">No City Rides yet. Choose your pickup and destination above to request your first ride.</p>
            )}
            {myRides.length > 0 && (
              <ul className="mt-3 divide-y divide-border">
                {myRides.map((ride, i) => (
                  <motion.li
                    key={ride.id}
                    variants={rowVariants}
                    initial="hidden"
                    animate="show"
                    transition={{ delay: i * STAGGER_MS }}
                  >
                    <button
                      type="button"
                      onClick={() => selectRide(ride)}
                      aria-pressed={booking?.id === ride.id}
                      className={`flex w-full items-start justify-between gap-3 rounded-2xl px-3 py-3 text-start transition-colors hover:bg-secondary/50 ${booking?.id === ride.id ? "bg-secondary/60" : ""}`}
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-bold">{ride.code} · {money(ride.totalMinor)}</span>
                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{ride.pickup.label} → {ride.dropoff.label}</span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">{new Date(ride.createdAt).toLocaleString("en-KE")}</span>
                      </span>
                      <StatusPill status={ride.status} />
                    </button>
                  </motion.li>
                ))}
              </ul>
            )}
          </section>
        )}
      </main>

      <SiteNav />
    </div>
  );
}
