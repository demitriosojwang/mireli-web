"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PaySheet } from "@/components/pay-sheet";
import { AuthSheet } from "@/components/auth-sheet";
import { PassengerPlaceLookup, type PassengerPlace } from "@/components/passenger/PassengerPlaceLookup";
import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";
import { api, useMe, detailsComplete, type PassengerDetails } from "@/lib/client";
import { ksh, fmtTime } from "@/lib/format";
import { MIRELI_SUPPORT_PHONE_LOCAL, MIRELI_SUPPORT_WHATSAPP_NUMBER } from "@/lib/support";
import { DEFAULT_FULL_REFUND_CUTOFF_MINUTES, describeCancellationCutoff } from "@/lib/cancellation-policy";
import { NATIONALITIES, DEFAULT_NATIONALITY } from "@/lib/nationalities";
import { calculateSharedFare, calculateSharedSeatFare, DEFAULT_BOOKING_FEE_AMOUNT } from "@/lib/pricing";
import { calculateCharterFare, calculateStageCharterDriverFare } from "@/lib/charter-pricing";
import { calculateCharterVat, calculateIncludedVat } from "@/lib/charter-vat";
import { calculateVehicleBookingFee, isPerRideVehicle } from "@/lib/vehicle-fares";
import type { VehicleCategory } from "@/lib/vehicle-types";
import { Crown, Home, Loader2, MapPin, Ticket as TicketIcon, TrainFront, Plane, UserRound, AlarmClock, LogIn } from "lucide-react";
import { DotBadge } from "@/components/app/shared";

export interface Stage {
  id: string;
  name: string;
  order: number;
  fare: number;
  homeSurcharge?: number;
}

export interface TrainInfo {
  id: string;
  name: string;
  mtmTime: string;
  ntmTime: string;
  eventKind: "departs_mtm" | "arrives_mtm";
}

export interface BookableTrip {
  id: string;
  routeId: string;
  routeName: string;
  durationMinutes: number;
  charterPrice: number;
  platformFeeAmount: number;
  cancellationCutoffMinutes?: number;
  direction: string;
  departureAt: string;
  terminusAt: string;
  train: TrainInfo | null;
  status: string;
  capacity: number;
  seatsLeft: number;
  bookable: boolean;
  lockNote?: string | null;
  pointsLabel: "drop-off" | "pickup";
  vehicle?: { cabType: string } | null;
  shuttle?: { id: string; airportCode: string; airportName: string; direction: "FROM_AIRPORT" | "TO_AIRPORT" } | null;
}

export interface BookableTripWithStages extends BookableTrip {
  stages: Stage[];
}

/** Everything the main view collected before the sheet opens. */
export interface BookingDraft {
  trip: BookableTripWithStages;
  stageId: string;
  travelDate: string;
  seats: number;
  charter: boolean;
  vehicleCategory: VehicleCategory;
  homePickup: boolean;
  homeAddress: string;
  homeLocation: PassengerPlace | null;
  useCredit: boolean;
}

interface CreateResponse {
  booking: {
    id: string;
    code: string;
    status: string;
    fareAmount: number;
    baseFareAmount: number;
    isCharter: boolean;
    vatAmount: number;
    vatInclusive: boolean;
    platformFeeAmount: number;
    homeSurcharge: number;
    seats: number;
    offstageQuote: { nearestStageName: string; distanceMeters: number; surchargePerSeat: number } | null;
    creditApplied: number;
    cashDue: number;
    stageName: string;
    allocationNote: string | null;
    paymentNeedsReview?: boolean;
    passengerName: string | null;
    passengerPhone: string | null;
    trip: {
      departureAt: string;
      routeName: string;
      driver: { name: string; plate?: string | null; phone?: string | null } | null;
    } | null;
  };
}

const GUEST_LIMIT_COPY =
  "You can only book up to 1 seat without logging in. Login to book more seats.";

/** Primary-passenger details typed on this device prefill the next booking —
 *  convenience only, never an account. */
const GUEST_KEY = "mireli.guest";

const EMPTY_DETAILS: PassengerDetails = {
  fullName: "",
  idType: "id",
  idNumber: "",
  nationality: DEFAULT_NATIONALITY,
  gender: "",
  email: "",
  phone: "",
};

function loadGuestDetails(): PassengerDetails {
  if (typeof window === "undefined") return { ...EMPTY_DETAILS };
  try {
    const raw = window.localStorage.getItem(GUEST_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<PassengerDetails>;
      // Older builds cached national ID/passport numbers in local storage.
      // Remove that sensitive field and require it again for this booking.
      if (Object.prototype.hasOwnProperty.call(saved, "idNumber")) {
        delete saved.idNumber;
        window.localStorage.setItem(GUEST_KEY, JSON.stringify(saved));
      }
      return { ...EMPTY_DETAILS, ...saved, idNumber: "" };
    }
  } catch {}
  return { ...EMPTY_DETAILS };
}

function blankToDefault(d: PassengerDetails): PassengerDetails {
  return { ...d, nationality: d.nationality || DEFAULT_NATIONALITY };
}

export function BookingSheet(props: Omit<Parameters<typeof BookingSheetContent>[0], "identity">) {
  const identity = useMe();
  // Gate only the first identity load. A later refresh (e.g. after a booking
  // is created) must not unmount the content, or its confirmation state and
  // pay sheet are lost and the passenger lands back on the blank form.
  const identityReady = !identity.loading || identity.me !== null || identity.error !== null;
  return props.open && props.draft && identityReady
    ? <BookingSheetContent key={props.draft.trip.id} {...props} identity={identity} /> : null;
}

function BookingSheetContent({
  open,
  onClose,
  draft,
  onBooked,
  onAddressPreview,
  identity,
}: {
  open: boolean;
  onClose: () => void;
  draft: BookingDraft | null;
  onBooked: () => void;
  onAddressPreview?: (place: PassengerPlace | null) => void;
  identity: ReturnType<typeof useMe>;
}) {
  const { me, refresh } = identity;
  const creditBalance = me?.creditBalance || 0;
  const [homeAddress, setHomeAddress] = useState(draft?.homeAddress || "");
  const [addressPlace, setAddressPlace] = useState<PassengerPlace | null>(draft?.homeLocation ?? null);
  const toTerminus = draft?.trip.direction === "TO_TERMINUS";
  const stationQuery = `${PASSENGER_TERMINUS.lat},${PASSENGER_TERMINUS.lng}`;
  const addressQuery = addressPlace ? `${addressPlace.lat},${addressPlace.lng}` : "";
  const addressDirections = addressPlace ? new URLSearchParams({
    api: "1", travelmode: "driving",
    origin: toTerminus ? addressQuery : stationQuery,
    destination: toTerminus ? stationQuery : addressQuery,
  }) : null;
  const [locationQuoteConsent, setLocationQuoteConsent] = useState(false);
  const [useCredit, setUseCredit] = useState(draft?.useCredit || false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateResponse["booking"] | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [details, setDetails] = useState<PassengerDetails>(() => {
    const p = me?.passenger;
    if (p && !p.isGuest) {
      return {
        fullName: p.name || "",
        idType: p.idType === "passport" ? "passport" : "id",
        idNumber: p.idNumber || "",
        nationality: p.nationality || DEFAULT_NATIONALITY,
        gender: p.gender || "",
        email: p.email || "",
        phone: p.phone || "",
      };
    }
    return blankToDefault(loadGuestDetails());
  });

  const trip = draft?.trip;
  const stage = useMemo(() => trip?.stages.find((s) => s.id === draft?.stageId), [trip, draft?.stageId]);
  const offstageShared = !!draft?.homePickup && !draft.charter;

  const isGuest = me?.passenger?.isGuest ?? true;
  const guestUsed = me?.passenger?.guestUsed ?? false;

  const fare = trip && stage
    ? (draft?.charter
      ? draft.homePickup
        ? calculateCharterFare(trip.capacity, stage.fare)
        : calculateStageCharterDriverFare(trip.capacity, stage.fare)
      : calculateSharedFare(stage.fare, trip.capacity, draft?.seats || 1))
    : 0;
  const stageCharter = !!draft?.charter && !draft.homePickup;
  const vatInclusive = !!draft && !trip?.shuttle &&
    ((isPerRideVehicle(draft.vehicleCategory) && !draft.charter) || stageCharter);
  const vatAmount = draft?.charter
    ? draft.homePickup ? calculateCharterVat(fare) : calculateIncludedVat(fare)
    : vatInclusive
      ? calculateIncludedVat(fare)
      : 0;
  const bookingFeePerSeat = trip?.platformFeeAmount ?? DEFAULT_BOOKING_FEE_AMOUNT;
  const platformFeeAmount = trip
    ? stageCharter
      ? bookingFeePerSeat * trip.capacity
      : calculateVehicleBookingFee({ cabType: trip.vehicle?.cabType, configuredPerSeatFee: bookingFeePerSeat, seats: draft?.seats || 1, charter: !!draft?.charter })
    : 0;
  const total = fare + (draft?.charter ? draft.homePickup ? vatAmount : platformFeeAmount : platformFeeAmount);
  const creditApplied = useCredit ? Math.min(creditBalance, total) : 0;
  const cashDue = total - creditApplied;
  const detailsOk = detailsComplete(details);

  /** Guests: 1 seat, 1 booking — anything more needs a Mi-Reli account. */
  const guestBlocked = isGuest && (guestUsed || (draft?.seats ?? 1) > 1 || draft?.charter);

  function set<K extends keyof PassengerDetails>(key: K, value: PassengerDetails[K]) {
    setDetails((d) => ({ ...d, [key]: value }));
  }

  async function confirm() {
    if (!trip || !draft || !detailsOk) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreateResponse>("/api/bookings", {
        body: {
          routeId: trip.routeId,
          tripId: trip.id,
          direction: trip.direction,
          stageId: draft.stageId,
          homePickup: draft.homePickup,
          homeAddress: draft.homePickup ? homeAddress : undefined,
          homeLocation: draft.charter && draft.homePickup && addressPlace
            ? { lat: addressPlace.lat, lng: addressPlace.lng }
            : undefined,
          locationQuoteConsent: offstageShared && locationQuoteConsent,
          seats: draft.charter ? 1 : draft.seats,
          isCharter: draft.charter,
          applyCredit: useCredit && creditBalance > 0,
          travelDate: draft.travelDate,
          passengerName: details.fullName.trim(),
          passengerPhone: details.phone,
          passengerEmail: details.email.trim(),
          passengerIdType: details.idType,
          passengerIdNumber: details.idNumber.trim(),
          passengerNationality: details.nationality,
          passengerGender: details.gender,
        },
      });
      try {
        const savedDetails: Omit<PassengerDetails, "idNumber"> = {
          fullName: details.fullName.trim(),
          idType: details.idType,
          nationality: details.nationality,
          gender: details.gender,
          email: details.email.trim(),
          phone: details.phone,
        };
        window.localStorage.setItem(GUEST_KEY, JSON.stringify(savedDetails));
      } catch {}
      setCreated(res.booking);
      await refresh();
      onBooked();
      if (res.booking.cashDue > 0 && !res.booking.paymentNeedsReview && !offstageShared) {
        setPayOpen(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Booking failed");
    } finally {
      setBusy(false);
    }
  }

  async function onAuthed() {
    setAuthOpen(false);
    await refresh();
    setError(null);
  }

  if (!trip || !draft) return null;

  const isCharter = draft.charter;

  return (
    <>
      <Sheet open={open && !payOpen} onOpenChange={(v) => !v && onClose()}>
        <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto">
          <SheetHeader>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <SheetTitle className="flex flex-wrap items-center gap-2 text-xl">
                  {trip.routeName}
                  {isCharter && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] text-violet-900">
                      <Crown className="h-3 w-3" /> Private charter
                    </span>
                  )}
                </SheetTitle>
                <SheetDescription className="mt-1 flex flex-wrap items-center gap-2">
                  <DotBadge status={trip.status} />
                </SheetDescription>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  {offstageShared ? "Address quote" : isCharter ? "Total fare" : draft.seats > 1 ? `${draft.seats} seats` : "Fare"}
                </div>
                <div className="text-lg font-bold tabular-nums text-primary">
                  {offstageShared ? "Shown before payment" : ksh(total)}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  {offstageShared
                    ? "Nearest-stage fare + road distance + Mireli fee"
                    : isCharter
                    ? draft.homePickup
                      ? `${ksh(platformFeeAmount)} fee included in the address-charter share`
                      : `${ksh(platformFeeAmount)} Mi-Reli fee for the cab; VAT withheld from driver fare`
                    : vatInclusive
                      ? "KSh 100 Mi-Reli fee per ride"
                    : `${ksh(bookingFeePerSeat)} × ${draft.seats} seat${draft.seats === 1 ? "" : "s"} Mireli fee`}
                </div>
                {isCharter && (
                  <div className="text-[10px] text-muted-foreground">
                    {draft.homePickup
                      ? `${trip.capacity} seats × (${ksh(stage?.fare || 0)} stage fare + KSh 100 address uplift)`
                      : `${trip.capacity} seats × (${ksh(stage?.fare || 0)} driver fare + KSh 50 Mi-Reli fee)`}
                  </div>
                )}
                {!isCharter && draft.seats > 1 && (
                  <div className="text-[10px] text-muted-foreground">
                    {draft.seats} × {ksh(stage ? calculateSharedSeatFare(stage.fare, trip.capacity) : 0)}
                  </div>
                )}
              </div>
            </div>
          </SheetHeader>

          {created ? (
            <div className="space-y-4 px-4 pb-2">
              <div className="flex flex-col items-center gap-2 py-4 text-center">
                <div className={`flex h-12 w-12 items-center justify-center rounded-full ${created.cashDue > 0 || created.paymentNeedsReview ? "bg-amber-100" : "bg-emerald-100"}`}>
                  <TicketIcon className={`h-7 w-7 ${created.cashDue > 0 || created.paymentNeedsReview ? "text-amber-700" : "text-emerald-600"}`} />
                </div>
                <h3 className="text-lg font-semibold">
                  {created.paymentNeedsReview
                    ? `Payment received · ${created.code}`
                    : created.cashDue > 0 ? `Departure held · ${created.code}` : `Booking ${created.code} confirmed`}
                </h3>
                <p className="max-w-xs text-sm text-muted-foreground">
                  {created.paymentNeedsReview
                    ? "We received payment but need to confirm your driver assignment. Contact Mireli support using the details below; please do not pay again."
                    : created.cashDue > 0
                    ? created.offstageQuote
                      ? `Karibu ${created.passengerName?.split(" ")[0] || ""} — review the distance quote below, then continue to M-Pesa. We assign your driver and vehicle after payment.`
                      : `Karibu ${created.passengerName?.split(" ")[0] || ""} — complete the M-Pesa payment to confirm. We assign your driver and vehicle after payment, then send your ticket.`
                    : `Karibu ${created.passengerName?.split(" ")[0] || ""} — fully covered by your travel credit, your seat is confirmed.`}
                </p>
              </div>
              <div className="rounded-lg border bg-muted/40 p-3 text-sm [font-variant-numeric:tabular-nums]">
                {created.offstageQuote && (
                  <>
                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">Nearest approved SGR stage</span>
                      <span className="text-right font-medium">{created.offstageQuote.nearestStageName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Stage fare · {created.seats} seat{created.seats === 1 ? "" : "s"}</span>
                      <span className="font-medium">{ksh(created.baseFareAmount)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Road distance</span>
                      <span className="font-medium">{(created.offstageQuote.distanceMeters / 1000).toFixed(1)} km</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        Distance surcharge · {ksh(created.offstageQuote.surchargePerSeat)} × {created.seats}
                      </span>
                      <span className="font-medium">{ksh(created.homeSurcharge)}</span>
                    </div>
                  </>
                )}
                {!created.offstageQuote && (
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">{created.isCharter ? draft?.homePickup ? "Address charter fare" : "Driver fare total" : "Driver fare"}</span>
                    <span className="font-medium">{ksh(created.baseFareAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{created.isCharter
                    ? draft?.homePickup ? "Mi-Reli fee (inside address-charter share)" : `Mi-Reli fee × ${trip?.capacity ?? 0} cab seats`
                    : created.vatInclusive ? "Mi-Reli fee per ride" : "Mi-Reli fee"}</span>
                  <span>{ksh(created.platformFeeAmount)}</span>
                </div>
                {created.vatAmount > 0 && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>{created.isCharter && !draft?.homePickup
                      ? "VAT withheld from driver fare; not added to passenger total"
                      : created.vatInclusive ? "VAT included in ride fare" : "VAT · 16% added on top"}</span>
                    <span>{ksh(created.vatAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Total before credit</span>
                  <span className="font-medium">{ksh(created.fareAmount)}</span>
                </div>
                {created.offstageQuote && (
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Driver share after trip</span>
                    <span>{ksh(created.baseFareAmount + created.homeSurcharge)}</span>
                  </div>
                )}
                {created.creditApplied > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Paid with credit</span>
                    <span>−{ksh(created.creditApplied)}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-muted-foreground">M-Pesa</span>
                  <span className="font-medium">{ksh(created.cashDue)}</span>
                </div>
                {created.allocationNote && (
                  <p className="mt-2 text-xs text-muted-foreground">{created.allocationNote}</p>
                )}
              </div>
              {created.paymentNeedsReview ? (
                <div className="grid grid-cols-2 gap-2">
                  <a className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-center text-sm font-medium text-amber-950" href={`tel:${MIRELI_SUPPORT_PHONE_LOCAL}`}>
                    Call support
                  </a>
                  <a className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-center text-sm font-medium text-amber-950" href={`https://wa.me/${MIRELI_SUPPORT_WHATSAPP_NUMBER}?text=${encodeURIComponent(`Payment assignment review for booking ${created.code}; please help. I will not pay again.`)}`} target="_blank" rel="noreferrer">
                    WhatsApp support
                  </a>
                </div>
              ) : created.cashDue > 0 ? (
                <Button className="w-full" onClick={() => setPayOpen(true)}>
                  Complete booking · {ksh(created.cashDue)} with M-Pesa
                </Button>
              ) : (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                  Mireli handles driver settlement after the trip; you do not pay the driver directly.
                </div>
              )}
              <Button variant="outline" className="w-full" onClick={onClose}>
                {created.paymentNeedsReview ? "Close" : created.cashDue > 0 ? "Pay later from My rides" : "Done"}
              </Button>
            </div>
          ) : identity.error || !me?.session ? (
            <div className="space-y-3 px-4 pb-2" role="alert">
              <p className="text-sm text-destructive">
                We couldn&apos;t start a secure booking session, so this booking has not been submitted.
              </p>
              <Button variant="outline" className="w-full" onClick={() => void refresh()}>
                Try again
              </Button>
            </div>
          ) : (
            <div className="space-y-4 px-4 pb-2">
              {/* Route info */}
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-lg bg-secondary/60 p-3">
                  <div className="mb-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <MapPin className="h-3 w-3" />{" "}
                    {draft.homePickup
                      ? trip.direction === "FROM_TERMINUS"
                        ? "Drop-off near"
                        : "Pickup near"
                      : trip.shuttle
                        ? trip.direction === "FROM_AIRPORT" ? "Drop-off at terminus" : "Airport destination"
                      : trip.direction === "FROM_TERMINUS"
                        ? "Drop-off point"
                        : "Pickup point"}
                  </div>
                  <div className="font-medium">{stage?.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {trip.shuttle ? "airport shuttle" : draft.homePickup ? "door-to-door" : "shared stage"}
                  </div>
                </div>
                <div className="rounded-lg bg-secondary/60 p-3">
                  <div className="mb-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                    {trip.shuttle ? <Plane className="h-3 w-3" /> : <TrainFront className="h-3 w-3" />}
                    {trip.shuttle ? "Airport shuttle" : "Train"}
                  </div>
                  <div className="font-medium">{trip.shuttle?.airportName ?? trip.train?.name ?? "Shuttle"}</div>
                  <div className="text-xs text-muted-foreground">
                    {trip.shuttle
                      ? trip.direction === "FROM_AIRPORT" ? "Airport → Mombasa Terminus" : "Mombasa Terminus → airport"
                      : trip.direction === "FROM_TERMINUS"
                      ? `Meets · MTM ${trip.train?.mtmTime ?? fmtTime(trip.departureAt)}`
                      : `Catches · MTM ${trip.train?.mtmTime ?? fmtTime(trip.departureAt)}`}
                  </div>
                  <div className="text-xs text-muted-foreground">Cab departs {fmtTime(trip.departureAt)}</div>
                </div>
              </div>

              {/* Stage arrival rule — cabs leave stages 2h before the train,
                  waiting at most 15 min for a silent passenger. */}
              {trip.direction === "TO_TERMINUS" && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <AlarmClock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                  <span>
                    Be at <b>{stage?.name || "your stage"}</b> by <b>{fmtTime(trip.departureAt)}</b> — cabs leave exactly 2 hours before the train. The driver waits at most 15 minutes if you haven&apos;t arrived and haven&apos;t notified them; after that the seat travels without you.
                  </span>
                </div>
              )}

              {draft.homePickup && (
                <div className="space-y-1.5">
                  <Label htmlFor="draft-address" className="flex items-center gap-1 text-xs">
                    <Home className="h-3 w-3" /> Desired {trip.direction === "FROM_TERMINUS" ? "drop-off" : "pickup"} address
                  </Label>
                  <Input
                    id="draft-address"
                    value={homeAddress}
                    maxLength={200}
                    autoComplete="street-address"
                    onChange={(e) => {
                      setHomeAddress(e.target.value);
                      setAddressPlace(null);
                      onAddressPreview?.(null);
                      setLocationQuoteConsent(false);
                    }}
                    placeholder="e.g. Near Naivas Bamburi, gate 2"
                    className="h-9"
                  />
                  <PassengerPlaceLookup address={homeAddress} onSelect={(place) => {
                    setHomeAddress(place.address);
                    setAddressPlace(place);
                    setLocationQuoteConsent(false);
                    onAddressPreview?.(place);
                  }} />
                  {addressDirections && <a className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline"
                    href={`https://www.google.com/maps/dir/?${addressDirections}`} target="_blank" rel="noreferrer">Open directions</a>}

                  {offstageShared && (
                    <label className="flex items-start gap-2 rounded-lg border bg-card p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                      <Checkbox
                        id="location-quote-consent"
                        checked={locationQuoteConsent}
                        onCheckedChange={(checked) => setLocationQuoteConsent(checked === true)}
                        className="mt-0.5"
                      />
                      <span>
                        Send this address to Amazon Location once to find the nearest approved stage and driving distance. Mireli keeps the address with this booking for the driver; the map coordinates are not saved by Mireli.
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Primary passenger — personal details + contact info. */}
              <div className="space-y-3 rounded-lg border bg-card p-3">
                <div className="flex items-center justify-between">
                  <Label className="flex items-center gap-1 text-xs">
                    <UserRound className="h-3 w-3" /> Primary passenger
                  </Label>
                  <span className="text-[10px] text-muted-foreground">
                    {isGuest ? "book as a guest — no account needed" : "details from your account"}
                  </span>
                </div>

                {guestBlocked && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                    <p className="font-medium">{GUEST_LIMIT_COPY}</p>
                    <p className="mt-1 text-amber-800">
                      Create your Mi-Reli account with the exact same details you booked with — your rides and credit carry over.
                    </p>
                    <Button size="sm" className="mt-2 h-8 w-full" onClick={() => setAuthOpen(true)}>
                      <LogIn className="mr-1 h-3.5 w-3.5" /> Login to book more seats
                    </Button>
                  </div>
                )}

                <div className="space-y-2">
                  <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">Personal details</Label>
                  <Input
                    value={details.fullName}
                    onChange={(e) => set("fullName", e.target.value)}
                    placeholder="Full name (as on your ID)"
                    className="h-9"
                    autoComplete="name"
                  />
                  <div className="grid grid-cols-[110px_1fr] gap-2">
                    <Select value={details.idType} onValueChange={(v) => set("idType", v as PassengerDetails["idType"])}>
                      <SelectTrigger className="h-9 w-full text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="id">National ID</SelectItem>
                        <SelectItem value="passport">Passport</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      value={details.idNumber}
                      onChange={(e) => set("idNumber", e.target.value)}
                      placeholder={details.idType === "passport" ? "Passport number" : "ID number"}
                      className="h-9"
                      inputMode="text"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">Nationality</Label>
                      <Select value={details.nationality || DEFAULT_NATIONALITY} onValueChange={(v) => set("nationality", v)}>
                        <SelectTrigger className="h-9 w-full text-xs">
                          <SelectValue placeholder="Select nationality" />
                        </SelectTrigger>
                        <SelectContent className="max-h-64">
                          {NATIONALITIES.map((n) => (
                            <SelectItem key={n} value={n} className="text-xs">
                              {n}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[10px] text-muted-foreground">Gender</Label>
                      <Select value={details.gender || undefined} onValueChange={(v) => set("gender", v)}>
                        <SelectTrigger className="h-9 w-full text-xs">
                          <SelectValue placeholder="Select gender" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="female" className="text-xs">Female</SelectItem>
                          <SelectItem value="male" className="text-xs">Male</SelectItem>
                          <SelectItem value="other" className="text-xs">Other</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>

                <Separator className="my-0.5" />

                <div className="space-y-2">
                  <Label className="text-[11px] uppercase tracking-wide text-muted-foreground">Contact info</Label>
                  <Input
                    type="email"
                    value={details.email}
                    onChange={(e) => set("email", e.target.value)}
                    placeholder="Email address"
                    className="h-9"
                    autoComplete="email"
                  />
                  <Input
                    value={details.phone}
                    onChange={(e) => set("phone", e.target.value)}
                    placeholder="M-Pesa number · 07XX XXX XXX"
                    inputMode="tel"
                    className="h-9"
                    autoComplete="tel"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    We reach this number with the M-Pesa prompt and pickup updates. Your name goes on the seat list the driver sees.
                  </p>
                </div>
              </div>

              {/* Fare breakdown */}
              <div className="space-y-1.5 rounded-lg border bg-card p-3 text-xs">
                {offstageShared ? (
                  <>
                    <p className="leading-relaxed text-muted-foreground">
                      We’ll calculate the nearest approved SGR stage and shortest drivable route. The exact total and driver share will appear here after you continue, before you open M-Pesa.
                    </p>
                    {creditBalance > 0 && (
                      <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2">
                        <Checkbox checked={useCredit} onCheckedChange={(v) => setUseCredit(v === true)} className="mt-0.5" />
                        <span className="text-emerald-900">
                          Apply up to {ksh(creditBalance)} travel credit after the quote
                          <span className="block text-[10px] text-emerald-800">Any unused balance remains valid for 30 days.</span>
                        </span>
                      </label>
                    )}
                  </>
                ) : (
                  <>
                <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                    {isCharter ? draft.homePickup ? "Address charter fare" : "Driver fare total" : isPerRideVehicle(draft.vehicleCategory) ? "Ride fare" : `Fare × ${draft.seats}`}
                  </span>
                  <span className="font-medium tabular-nums">{ksh(fare)}</span>
                </div>
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>{isCharter ? draft.homePickup ? "Mi-Reli fee (inside address-charter share)" : `Mi-Reli fee × ${trip?.capacity ?? 0} cab seats` : isPerRideVehicle(draft.vehicleCategory) ? "Mi-Reli fee per ride" : `Mi-Reli fee × ${draft.seats} seat${draft.seats === 1 ? "" : "s"}`}</span>
                  <span className="font-medium tabular-nums">{ksh(platformFeeAmount)}</span>
                </div>
                {vatAmount > 0 && (
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span>{draft.charter && !draft.homePickup
                      ? "VAT withheld from driver fare; not added to passenger total"
                      : vatInclusive ? "VAT included in ride fare" : "VAT · 16% added on top"}</span>
                    <span className="font-medium tabular-nums">{ksh(vatAmount)}</span>
                  </div>
                )}
                {creditBalance > 0 && (
                  <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2">
                    <Checkbox checked={useCredit} onCheckedChange={(v) => setUseCredit(v === true)} className="mt-0.5" />
                    <span className="text-emerald-900">
                      Use travel credit — {ksh(creditBalance)} available
                      <span className="block text-[10px] text-emerald-800">
                        Partial use supported — leftover stays as credit, valid 30 days.
                      </span>
                    </span>
                  </label>
                )}
                {creditApplied > 0 && (
                  <div className="flex items-center justify-between text-emerald-700">
                    <span>Travel credit applied</span>
                    <span className="font-medium tabular-nums">−{ksh(creditApplied)}</span>
                  </div>
                )}
                <Separator className="my-1" />
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">To pay now</span>
                  <span className="text-sm font-bold tabular-nums text-primary">
                    {cashDue > 0 ? ksh(cashDue) : "Nothing — credit covers it"}
                  </span>
                </div>
                  </>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-muted-foreground">
                To cancel, call or WhatsApp Mireli at {MIRELI_SUPPORT_PHONE_LOCAL}. Notice at least {describeCancellationCutoff(trip.cancellationCutoffMinutes ?? DEFAULT_FULL_REFUND_CUTOFF_MINUTES)} before pickup gets a full refund; later notice gets 75% travel credit for 30 days and 25% is forfeited.
              </p>

              {error && <p className="text-sm text-destructive">{error}</p>}
            </div>
          )}

          {!created && !identity.error && me?.session && (
            <SheetFooter className="px-4 pb-4">
              {guestBlocked ? (
                <p className="text-center text-[11px] text-muted-foreground">
                  Fill in your details, then login or sign up to complete this booking.
                </p>
              ) : (
                <Button variant="accent" className="h-11 w-full" disabled={busy || !draft.stageId || !detailsOk ||
                  (draft.homePickup && homeAddress.trim().length < 5) || (draft.charter && draft.homePickup && !addressPlace) || (offstageShared && !locationQuoteConsent)} onClick={confirm}>
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : isCharter ? (
                    `Book charter · ${ksh(total)}`
                  ) : offstageShared ? (
                    "Continue · get address quote"
                  ) : (
                    `Reserve ${draft.seats > 1 ? `${draft.seats} seats` : "seat"} · ${ksh(total)}`
                  )}
                </Button>
              )}
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>

      <AuthSheet
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        initialDetails={details}
        onAuthed={onAuthed}
      />

      {created && (
        <PaySheet
          open={payOpen}
          onClose={() => {
            setPayOpen(false);
            onClose();
          }}
          booking={{
            id: created.id,
            code: created.code,
            cashDue: created.cashDue,
            routeName: created.trip?.routeName,
            departureAt: created.trip?.departureAt,
            stageName: created.stageName,
            passengerName: created.passengerName,
            passengerPhone: created.passengerPhone,
            driver: created.trip?.driver
              ? { name: created.trip.driver.name, plate: created.trip.driver.plate, phone: created.trip.driver.phone }
              : null,
          }}
          onPaid={onBooked}
        />
      )}
    </>
  );
}
