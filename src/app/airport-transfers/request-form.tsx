"use client";

import { PassengerPlaceLookup, type PassengerPlace } from "@/components/passenger/PassengerPlaceLookup";
import { isTransferPin, type TransferPin } from "@/lib/airport-transfer-pins";
import { AIRPORT_TRANSFER_IDS, getAirportByCode, isAirportTransferId, type AirportTransferId } from "@/lib/airport-catalogue";
import { ArrowLeft, ArrowRight, Plane, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { nairobiToday } from "@/lib/nairobi-time";
import { api, useMe } from "@/lib/client";
import { PaySheet } from "@/components/pay-sheet";
import { ksh } from "@/lib/format";

// Every Kenyan airport enabled for private transfers: Mombasa, Diani, Malindi,
// Lamu, Vipingo, Nairobi (JKIA and Wilson), Kisumu and Eldoret.
export type TransferAirport = AirportTransferId;

const AIRPORTS: Record<TransferAirport, string> = {
  mba: "Moi International Airport",
  uka: "Diani (Ukunda) Airport",
  myd: "Malindi International Airport",
  lau: "Manda Airport (Lamu)",
  vpg: "Vipingo Ridge Airport",
  nbo: "JKIA (Nairobi)",
  wil: "Wilson Airport",
  kis: "Kisumu International",
  edl: "Eldoret International",
} as const;

const AIRPORT_AREAS: Record<TransferAirport, string> = {
  mba: "Mombasa & North Coast",
  uka: "Diani & South Coast",
  myd: "Malindi & Watamu",
  lau: "Lamu Archipelago",
  vpg: "Vipingo & Kilifi",
  nbo: "Nairobi",
  wil: "Nairobi",
  kis: "Kisumu",
  edl: "Eldoret",
};

export const AIRPORT_TRANSFER_OPTIONS = AIRPORT_TRANSFER_IDS.map((id) => {
  const airport = getAirportByCode(id.toUpperCase())!;
  return { id, label: AIRPORTS[id], area: AIRPORT_AREAS[id],
    point: { id: airport.code, name: AIRPORTS[id], lat: airport.lat, lng: airport.lng } };
});

type TransferDraft = {
  airport: TransferAirport;
  direction: "from" | "to";
  address: string;
  date: string;
  time: string;
  passengers: number;
  vehicleCapacity: number;
  flight: string;
  bags: string;
  pickupNote?: string;
  addressPin?: TransferPin | null;
  airportPin?: TransferPin | null;
};
const TRANSFER_DRAFT_KEY = "mireli:airport-transfer-draft";

type AirportRequest = {
  id: string;
  airport: TransferAirport;
  direction: "from" | "to";
  address: string;
  pickupAt: string;
  status: string;
  passengers: number;
  vehicleCapacity: number;
  fareAmount: number;
  driver: { name: string; plate: string; phone: string | null } | null;
  navigation?: TrackedTransfer["navigation"];
  position?: TrackedTransfer["position"];
};

export type TrackedTransfer = {
  id: string;
  status: string;
  driver: AirportRequest["driver"];
  navigation: {
    pickup: { name: string; lat: number | null; lng: number | null };
    dropoff: { name: string; lat: number | null; lng: number | null };
    pickupNote: string | null;
    arrivedAt: string | null;
  };
  position: (TransferPin & { etaSeconds: number | null; seenAt: string }) | null;
};

const REQUEST_STATUS: Record<string, string> = {
  awaiting_payment: "Payment due",
  requested: "Awaiting driver acceptance",
  confirmed: "Confirmed",
  in_progress: "On the road",
  completed: "Completed",
  cancelled: "Cancelled",
};
const pickupFormat = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

export default function AirportRequestForm({
  airport, onAirportChange, direction, onDirectionChange, onPlaceChange, place, airportPin,
  onRestorePins, pinPicking, pinError, onAdjustPickup, onCancelPin, onTrack, onCloseTracking,
}: {
  airport: TransferAirport | null;
  onAirportChange: (airport: TransferAirport | null) => void;
  direction: "from" | "to";
  onDirectionChange: (direction: "from" | "to") => void;
  onPlaceChange: (place: PassengerPlace | null) => void;
  place: PassengerPlace | null;
  airportPin: TransferPin | null;
  onRestorePins: (draft: TransferDraft) => void;
  pinPicking: boolean;
  pinError: string;
  onAdjustPickup: (address: string) => void;
  onCancelPin: () => void;
  onTrack: (transfer: TrackedTransfer | null) => void;
  onCloseTracking: (close: () => void) => void;
}) {
  const { me, loading } = useMe();
  const passengerId = me?.passenger && !me.passenger.isGuest ? me.passenger.id : undefined;
  const [address, setAddress] = useState("");
  const [search, setSearch] = useState("");
  const [review, setReview] = useState<TransferDraft | null>(null);
  const [editing, setEditing] = useState(true);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [requests, setRequests] = useState<AirportRequest[]>([]);
  const [saving, setSaving] = useState(false);
  const [payingTransfer, setPayingTransfer] = useState<AirportRequest | null>(null);
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const tracked = requests.find((request) => request.id === trackedId);
  const closeTracking = useCallback(() => setTrackedId(null), []);
  useEffect(() => {
    onTrack(tracked?.navigation ? {
      id: tracked.id, status: tracked.status, driver: tracked.driver, navigation: tracked.navigation,
      position: !statusError && (tracked.status === "confirmed" || tracked.status === "in_progress") ? tracked.position ?? null : null,
    } : null);
  }, [tracked, onTrack, statusError]);
  useEffect(() => { onCloseTracking(closeTracking); }, [onCloseTracking, closeTracking]);
  const [hasAirportDrivers, setHasAirportDrivers] = useState<boolean | null>(null);
  const requestKey = useRef<string | null>(null);
  const requestRevision = useRef(0);
  const formRef = useRef<HTMLFormElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const fromAirport = direction === "from";
  const airportName = airport ? AIRPORTS[airport] ?? airport : "";
  const query = search.trim().toLowerCase();
  const airportMatches = query ? AIRPORT_TRANSFER_OPTIONS.filter(({ label, area, point }) =>
    `${label} ${area} ${point.id}`.toLowerCase().includes(query)
  ) : [];
  const shownReview = !editing && review && review.airport === airport && review.direction === direction ? review : null;

  useEffect(() => {
    const restore = window.setTimeout(() => {
      try {
        const raw = sessionStorage.getItem(TRANSFER_DRAFT_KEY);
        if (!raw) return;
        sessionStorage.removeItem(TRANSFER_DRAFT_KEY);
        const savedDraft = JSON.parse(raw) as TransferDraft;
        const saved = { ...savedDraft, vehicleCapacity: savedDraft.vehicleCapacity ?? 4 };
        if (!isAirportTransferId(saved.airport) ||
            (saved.direction !== "from" && saved.direction !== "to") ||
            typeof saved.address !== "string" || typeof saved.date !== "string" ||
            typeof saved.time !== "string" || !Number.isInteger(saved.passengers) ||
            saved.passengers < 1 || saved.passengers > 99 || typeof saved.flight !== "string" ||
            typeof saved.bags !== "string" || ![4, 6, 10, 11].includes(saved.vehicleCapacity) ||
            saved.passengers > saved.vehicleCapacity || !Number.isFinite(Date.parse(`${saved.date}T${saved.time}:00+03:00`))) return;
        onAirportChange(saved.airport);
        onDirectionChange(saved.direction);
        setAddress(saved.address);
        setReview(saved);
        onRestorePins(saved);
        setEditing(false);
      } catch { /* Draft storage is optional. */ }
    }, 0);
    return () => window.clearTimeout(restore);
  }, [onAirportChange, onDirectionChange, onRestorePins]);

  const refreshRequests = useCallback(async (signal?: AbortSignal) => {
    const revision = requestRevision.current;
    const { requests, hasAirportDrivers } = await api<{ requests: AirportRequest[]; hasAirportDrivers: boolean }>(
      "/api/airport-transfers", { signal, timeoutMs: 8_000 },
    );
    if (!signal?.aborted && revision === requestRevision.current) {
      setRequests(requests);
      setHasAirportDrivers(hasAirportDrivers);
      setStatusError("");
    }
  }, []);

  useEffect(() => {
    if (!passengerId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (!document.hidden) await refreshRequests(controller.signal);
      } catch {
        if (!controller.signal.aborted) setStatusError("Could not refresh transfers. Retrying…");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, trackedId ? 5_000 : 15_000);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [passengerId, refreshRequests, trackedId]);

  async function requestTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !airport) return;
    const fields = new FormData(event.currentTarget);
    if (!shownReview) {
      const date = String(fields.get("date") ?? "");
      const time = String(fields.get("time") ?? "");
      const pickupTime = new Date(`${date}T${time}:00+03:00`);
      if (address.trim().length < 3 || !Number.isFinite(pickupTime.getTime()) || pickupTime.getTime() <= Date.now()) {
        setError("Add an address and choose a pickup date and time in the future.");
        return;
      }
      const passengers = Number(fields.get("passengers"));
      const vehicleCapacity = Number(fields.get("vehicleCapacity"));
      if (![4, 6, 10, 11].includes(vehicleCapacity) || passengers < 1 || passengers > vehicleCapacity) {
        setError("Choose a vehicle that can carry everyone in your group.");
        return;
      }
      if (!isTransferPin(place)) {
        setError("Select the address from the search results or set its pin on the map to calculate the fare.");
        return;
      }
      setError("");
      requestKey.current = null;
      setReview({
        airport, direction, address: address.trim(), date, time,
        passengers,
        vehicleCapacity,
        flight: String(fields.get("flight") ?? "").trim(),
        bags: String(fields.get("bags") ?? "").trim(),
        pickupNote: String(fields.get("pickupNote") ?? "").trim(),
        addressPin: isTransferPin(place) ? { lat: place.lat, lng: place.lng } : null,
        airportPin,
      });
      setEditing(false);
      requestAnimationFrame(() => heading.current?.focus());
      return;
    }
    if (!passengerId) return;
    setError("");
    setSaving(true);
    try {
      requestKey.current ??= crypto.randomUUID();
      const { bags, ...details } = shownReview;
      const { transfer } = await api<{ transfer: AirportRequest }>("/api/airport-transfers", {
        method: "POST", timeoutMs: 10_000,
        body: { ...details, requestKey: requestKey.current, luggage: bags,
          contactPhone: String(fields.get("contactPhone") ?? "") },
      });
      requestKey.current = null;
      requestRevision.current++;
      setRequests(previous => [transfer, ...previous.filter(item => item.id !== transfer.id)]);
      setPayingTransfer(transfer);
      setReview(null);
      setEditing(true);
      setAddress("");
      onPlaceChange(null);
      onAirportChange(null);
      formRef.current?.reset();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not send your transfer request.");
    } finally {
      setSaving(false);
    }
  }

  async function cancelRequest(request: AirportRequest) {
    setSaving(true);
    setStatusError("");
    try {
      const { requests, hasAirportDrivers } = await api<{ requests: AirportRequest[]; hasAirportDrivers: boolean }>("/api/airport-transfers", {
        method: "PUT", timeoutMs: 10_000,
        body: { id: request.id, action: "cancel" },
      });
      requestRevision.current++;
      setRequests(requests);
      setHasAirportDrivers(hasAirportDrivers);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Could not update your transfer.");
    } finally {
      setSaving(false);
    }
  }
  const input = "mt-1 block h-11 min-w-0 w-full rounded-lg border border-input bg-background px-3 text-base";

  const trackingDetails = tracked?.navigation ? (
      <div className="grid gap-3 border-t py-3 text-sm">
        {statusError && <p role="status" className="text-muted-foreground">{statusError}</p>}
        {(tracked.status === "confirmed" || tracked.status === "in_progress") && (
          <dl className="grid gap-2">
            <div><dt className="text-xs text-muted-foreground">Scheduled pickup</dt><dd>{pickupFormat.format(new Date(tracked.pickupAt))} EAT</dd></div>
            {tracked.navigation.pickupNote && <div><dt className="text-xs text-muted-foreground">Pickup instructions</dt><dd>{tracked.navigation.pickupNote}</dd></div>}
          </dl>
        )}
        {tracked.status === "confirmed" && (
          <Button variant="outline" className="min-h-11 justify-self-start" disabled={saving} onClick={() => void cancelRequest(tracked)}>Cancel transfer</Button>
        )}
      </div>
  ) : null;

  return (
    <>
    {trackingDetails}
    <div className={trackingDetails ? "hidden" : "grid min-w-0 gap-4"}>
    {passengerId && (statusError || requests.length > 0) && (
      <section className="grid gap-3 rounded-3xl border bg-card p-5">
        <h2 className="text-xl font-semibold">Your airport transfers</h2>
        {statusError && <p role="status" className="text-sm text-destructive">{statusError}</p>}
        {requests.map(request => {
          const missed = request.status === "requested" && Date.parse(request.pickupAt) <= Date.now();
          return (
            <article key={request.id} className="grid gap-2 rounded-xl border p-3 text-sm">
                  <h3 className="font-semibold">{request.direction === "from" ? "From " : "To "}{AIRPORTS[request.airport] ?? request.airport}</h3>
              <p>{request.address} · {pickupFormat.format(new Date(request.pickupAt))} EAT</p>
              {request.fareAmount > 0 && <p className="font-semibold">{ksh(request.fareAmount)} due</p>}
              <p role="status" className="text-muted-foreground">
                {missed ? "Pickup time passed" : request.status === "confirmed" && request.navigation?.arrivedAt ? "Driver arrived at pickup" : REQUEST_STATUS[request.status]}
              </p>
              {request.driver && request.navigation && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" onClick={() => {
                    setTrackedId(trackedId === request.id ? null : request.id);
                    onCancelPin();
                  }}>{trackedId === request.id ? "Hide tracking" : "Track driver on map"}</Button>
                  <span role="status" className="text-xs text-muted-foreground">
                    {request.position?.etaSeconds != null
                      ? `About ${Math.ceil(request.position.etaSeconds / 60)} min to ${request.status === "in_progress" ? "drop-off" : "pickup"}`
                      : trackedId === request.id && !request.position ? "Waiting for a current driver location" : ""}
                  </span>
                </div>
              )}
              {request.driver && <p>{request.driver.name} · {request.driver.plate}
                {request.driver.phone && <> · <a className="underline" href={`tel:${request.driver.phone}`}>Call driver</a></>}
              </p>}
              {request.status === "awaiting_payment" && (
                <Button disabled={saving} className="justify-self-start" onClick={() => setPayingTransfer(request)}>Pay {ksh(request.fareAmount)}</Button>
              )}
              {["awaiting_payment", "requested", "confirmed"].includes(request.status) && (
                <Button variant="outline" className="justify-self-start" disabled={saving} onClick={() => void cancelRequest(request)}>Cancel transfer</Button>
              )}
            </article>
          );
        })}
      </section>
    )}
    <form ref={formRef} onSubmit={requestTransfer} onChange={() => { if (error) setError(""); }} className="grid min-w-0 gap-4">
      <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold tracking-tight outline-none">
        {shownReview ? "Confirm your transfer" : "Where to?"}
      </h1>
      {shownReview ? (
        <>
          <dl className="grid gap-3 rounded-2xl bg-muted/60 p-4 text-sm">
            <div><dt className="text-xs text-muted-foreground">Pickup</dt><dd>{fromAirport ? airportName : shownReview.address}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Drop-off</dt><dd>{fromAirport ? shownReview.address : airportName}</dd></div>
            {shownReview.pickupNote && <div><dt className="text-xs text-muted-foreground">Pickup instructions</dt><dd>{shownReview.pickupNote}</dd></div>}
            <div><dt className="text-xs text-muted-foreground">Pickup time</dt>
              <dd>{pickupFormat.format(new Date(`${shownReview.date}T${shownReview.time}:00+03:00`))} EAT · {shownReview.passengers} {shownReview.passengers === 1 ? "passenger" : "passengers"} · {shownReview.vehicleCapacity}-seat vehicle</dd>
            </div>
          </dl>
          <button type="button" disabled={saving} className="inline-flex min-h-11 items-center gap-2 justify-self-start text-sm font-semibold text-primary disabled:opacity-50" onClick={() => {
            setEditing(true);
            setError("");
            requestKey.current = null;
            requestAnimationFrame(() => heading.current?.focus());
          }}>
            <ArrowLeft className="size-4" aria-hidden /> Edit transfer
          </button>
          {passengerId && hasAirportDrivers === false && (
            <p role="status" className="text-sm text-muted-foreground">There are no approved airport drivers available to take requests right now.</p>
          )}
          {passengerId && <label className="text-sm font-medium">Contact number
            <input name="contactPhone" type="tel" required maxLength={30} className={input} autoComplete="tel" />
          </label>}
          {loading || passengerId
            ? <Button type="submit" disabled={loading || saving || hasAirportDrivers === false} className="min-h-12 w-full rounded-full">{saving ? "Preparing payment…" : "Continue to payment"}</Button>
            : <Button asChild className="min-h-12 w-full rounded-full">
              <Link href="/login?next=%2F%3Ftype%3Dairport" onNavigate={() => {
                try { sessionStorage.setItem(TRANSFER_DRAFT_KEY, JSON.stringify(shownReview)); } catch { /* Draft storage is optional. */ }
              }}>Sign in to request transfer</Link>
            </Button>}
          <p className="text-sm text-muted-foreground">You can see your request and its acceptance status here.</p>
        </>
      ) : (
        <>
          <div role="group" aria-label="Transfer direction" className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1">
            {(["from", "to"] as const).map((value) => (
              <button key={value} type="button" aria-pressed={direction === value}
                className={`min-h-11 rounded-full px-2 text-sm ${direction === value ? "bg-card font-semibold shadow-xs" : ""}`}
                onClick={() => { setEditing(true); onDirectionChange(value); }}>
                {value === "from" ? "From airport" : "To airport"}
              </button>
            ))}
          </div>
          {airport ? (
            <div className="flex items-center gap-3 border-b pb-2">
              <Plane aria-hidden className="size-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">{fromAirport ? "Pickup" : "Drop-off"}</p>
                <p className="text-sm font-semibold">{airportName}</p>
              </div>
              <button type="button" className="min-h-11 shrink-0 text-sm font-semibold text-primary" onClick={() => {
                setEditing(true);
                onAirportChange(null);
                setSearch("");
              }}>Change</button>
            </div>
          ) : (
            <div className="grid gap-2">
              <label className="text-sm font-medium">Search for an airport
                <span className="relative block">
                  <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-primary" />
                  <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                    className={`${input} rounded-full ps-9`} placeholder="Try JKIA, Moi, Kisumu or Eldoret" autoComplete="off" />
                </span>
              </label>
              {query && (
                <ul className="divide-y" aria-label="Matching airports">
                  {airportMatches.map((option) => (
                    <li key={option.id}>
                      <button type="button" onClick={() => { onAirportChange(option.id); setSearch(""); }}
                        className="flex min-h-12 w-full items-center gap-3 text-start text-sm hover:bg-primary/5">
                        <Plane aria-hidden className="size-4 shrink-0 text-primary" />
                        <span className="flex-1 font-semibold">{option.label}</span>
                        <span className="text-xs text-muted-foreground">{option.point.id}</span>
                      </button>
                    </li>
                  ))}
                  {!airportMatches.length && <li className="py-2 text-sm text-muted-foreground">No matching airport. Try JKIA, Moi, Kisumu or Eldoret.</li>}
                </ul>
              )}
              {!query && <p className="text-xs text-muted-foreground">Search or tap a pin on the map.</p>}
            </div>
          )}
          {airport && (
            <>
              <label className="text-sm font-medium">
                {fromAirport ? "Drop-off hotel or address" : "Pickup hotel or address"}
                <input name="address" className={input} required maxLength={160} value={address} onChange={(event) => {
                  setAddress(event.target.value);
                  onPlaceChange(null);
                }} placeholder="Hotel, estate or street address" />
              </label>
              <PassengerPlaceLookup address={address} onSelect={(result) => {
                setAddress(result.address);
                onPlaceChange(result);
              }} />
              <div className="grid gap-2">
                <Button type="button" variant="outline" className="justify-self-start rounded-full" disabled={!fromAirport && address.trim().length < 3}
                  onClick={() => { setTrackedId(null); if (pinPicking) onCancelPin(); else onAdjustPickup(address.trim()); }}>
                  {pinPicking ? "Cancel pin adjustment" : "Adjust pickup pin"}
                </Button>
                {(pinPicking || pinError) ? <p role="status" className="text-sm text-muted-foreground">
                  {pinError || "Tap the map to confirm where the driver should meet you."}
                </p> : (fromAirport ? airportPin : place) && <p role="status" className="text-xs text-muted-foreground">Pickup pin set. Your assigned driver will see this pin.</p>}
                <label className="text-sm font-medium">Pickup instructions
                  <input name="pickupNote" className={input} maxLength={120} defaultValue={review?.pickupNote} placeholder="Optional, e.g. arrivals exit or hotel gate" />
                </label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="min-w-0 text-sm font-medium">Pickup date<input name="date" type="date" min={nairobiToday()} required defaultValue={review?.date} className={input} /></label>
                <label className="min-w-0 text-sm font-medium">Pickup time (EAT)<input name="time" type="time" required defaultValue={review?.time} className={input} /></label>
                <label className="min-w-0 text-sm font-medium">Vehicle size<select name="vehicleCapacity" defaultValue={review?.vehicleCapacity ?? 4} className={input}>
                  <option value={4}>4-seat cab</option>
                  <option value={6}>6-seat cab</option>
                  <option value={10}>10-seat cab</option>
                  <option value={11}>11-seat cab</option>
                </select></label>
                <label className="min-w-0 text-sm font-medium">Passengers<input name="passengers" type="number" required min={1} max={11} defaultValue={review?.passengers ?? 1} className={input} /></label>
              </div>
              <details className="border-y py-3">
                <summary className="cursor-pointer text-sm font-medium">Add flight or luggage details</summary>
                <div className="mt-3 grid gap-3">
                  <label className="text-sm font-medium">Flight number<input name="flight" maxLength={20} defaultValue={review?.flight} placeholder="e.g. KQ 612" className={input} /></label>
                  <label className="text-sm font-medium">Luggage<input name="bags" maxLength={100} defaultValue={review?.bags} placeholder="e.g. 2 large suitcases" className={input} /></label>
                </div>
              </details>
              <Button type="submit" className="min-h-12 w-full rounded-full">Review transfer <ArrowRight className="size-4" aria-hidden /></Button>
            </>
          )}
        </>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </form>
    {payingTransfer && (
      <PaySheet
        open
        onClose={() => setPayingTransfer(null)}
        paymentEndpoint={`/api/airport-transfers/${payingTransfer.id}`}
        allowPaybill={false}
        serviceLabel="airport transfer"
        paymentCompleteDescription="Payment received. Your request is now available to airport drivers; we’ll update you when a driver accepts it. Mireli settles the driver after the transfer is complete."
        booking={{
          id: payingTransfer.id,
          code: `AIR-${payingTransfer.id.slice(-8).toUpperCase()}`,
          cashDue: payingTransfer.fareAmount,
        }}
        onPaid={() => { void refreshRequests(); }}
      />
    )}
    </div>
    </>
  );
}
