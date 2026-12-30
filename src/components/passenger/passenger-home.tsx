"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  ArrowRight,
  Briefcase,
  Bus,
  CalendarClock,
  CarFront,
  CircleUserRound,
  Clock3,
  Ellipsis,
  House,
  Loader2,
  MapPin,
  Mountain,
  Plane,
  Search,
  TrainFront,
  X,
} from "lucide-react";
import { ProfileChip, initials } from "@/components/app/profile-chip";
import { MireliLogo } from "@/components/logo";
import { SiteNav } from "@/components/site-chrome";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ApiError, api, useMe } from "@/lib/client";
import {
  removePlace,
  rideHrefForDropoff,
  savePlace,
  savedPlaceFor,
  useSavedPlaces,
  type SavedPlaceSlot,
} from "@/lib/saved-places";
import { cn } from "@/lib/utils";

type PlaceMatch = { id: string; name: string; detail: string; latitude: number; longitude: number };

type ServiceCard = {
  key: string;
  name: string;
  description: string;
  available: boolean;
  status: string;
  rolloutPhase: number;
  regions: string[];
};

const SLOT_COPY: Record<SavedPlaceSlot, { title: string; prompt: string; icon: typeof House }> = {
  home: { title: "Home", prompt: "Set your home address", icon: House },
  work: { title: "Work", prompt: "Set your work address", icon: Briefcase },
};

function placeLabel(place: PlaceMatch) {
  return (place.detail ? `${place.name}, ${place.detail}` : place.name).slice(0, 160);
}

function usePlaceSearch(query: string) {
  const [matches, setMatches] = useState<PlaceMatch[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    const requestSeq = ++seq.current;
    if (trimmed.length < 3) return;
    const timer = setTimeout(() => {
      setStatus("loading");
      setError(null);
      api<{ places: PlaceMatch[] }>("/api/ride-map", {
        body: { action: "places", query: trimmed },
        timeoutMs: 12_000,
      })
        .then(({ places }) => {
          if (requestSeq !== seq.current) return;
          setMatches(places);
          setStatus(places.length ? "ready" : "error");
          if (!places.length) setError("No match in Kenya. Try a town, landmark, estate or hotel name.");
        })
        .catch((caught) => {
          if (requestSeq !== seq.current) return;
          setStatus("error");
          setError(
            caught instanceof ApiError && caught.message
              ? caught.message
              : "Address lookup is unavailable right now. Please try again.",
          );
        });
    }, 420);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);

  return { matches, status, error };
}

function SuggestionList({
  query,
  matches,
  status,
  error,
  onPick,
  id,
}: {
  query: string;
  matches: PlaceMatch[];
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  onPick: (place: PlaceMatch) => void;
  id: string;
}) {
  const active = query.trim().length >= 3;
  if (!active || status === "idle") return null;
  return (
    <div id={id} className="absolute inset-x-0 top-full z-20 mt-2 overflow-hidden rounded-2xl border border-border bg-card shadow-lg">
      {status === "loading" && (
        <p role="status" className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Searching places across Kenya…
        </p>
      )}
      {status === "error" && error && (
        <p role="alert" className="px-4 py-3 text-xs text-muted-foreground">{error}</p>
      )}
      {status === "ready" && matches.length > 0 && (
        <ul className="divide-y divide-border" aria-label="Place suggestions">
          {matches.map((place) => (
            <li key={place.id}>
              <button
                type="button"
                className="flex min-h-12 w-full items-start gap-2.5 px-4 py-2.5 text-start text-sm transition-colors hover:bg-secondary/60"
                onClick={() => onPick(place)}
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
    </div>
  );
}

type ServiceTile = {
  key: string;
  label: string;
  icon: typeof CarFront;
  href?: string;
  planned?: boolean;
  action?: "more";
};

const TILES: ServiceTile[] = [
  { key: "ride", label: "Ride", icon: CarFront, href: "/ride" },
  { key: "reserve", label: "Reserve", icon: CalendarClock, planned: true },
  { key: "sgr", label: "SGR", icon: TrainFront, href: "/sgr" },
  { key: "airport", label: "Airport", icon: Plane, href: "/sgr?type=airport" },
  { key: "hire", label: "Hire", icon: Clock3, planned: true },
  { key: "shuttle", label: "Shuttle", icon: Bus, planned: true },
  { key: "tours", label: "Tours", icon: Mountain, planned: true },
  { key: "more", label: "More", icon: Ellipsis, action: "more" },
];

function tileClass(interactive: boolean) {
  return cn(
    "relative flex aspect-square flex-col items-center justify-center gap-1.5 rounded-2xl bg-secondary px-1 text-center text-[11px] font-semibold leading-tight text-secondary-foreground sm:text-xs",
    interactive
      ? "transition-colors hover:bg-secondary/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      : "cursor-default opacity-55",
  );
}

function serviceStatusText(service: ServiceCard) {
  if (service.available) return "Available now";
  if (service.status === "awaiting_approval") return "Awaiting approval";
  if (service.status === "disabled") return "Temporarily disabled";
  return "Planned — not yet available";
}

export function PassengerHome() {
  const router = useRouter();
  const { me, refresh } = useMe();
  const signedIn = Boolean(me?.passenger && !me.passenger.isGuest);
  const accountName = me?.passenger?.name || me?.session?.name || "";
  const [accountOpen, setAccountOpen] = useState(false);

  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { matches, status: lookupStatus, error: lookupError } = usePlaceSearch(searchOpen ? query : "");

  const [showAllServices, setShowAllServices] = useState(false);
  const [services, setServices] = useState<ServiceCard[]>([]);
  const [servicesStatus, setServicesStatus] = useState<"loading" | "ready" | "error">("loading");
  const [editorOpen, setEditorOpen] = useState(false);
  const savedPlaces = useSavedPlaces();
  const homePlace = savedPlaceFor(savedPlaces, "home");
  const workPlace = savedPlaceFor(savedPlaces, "work");

  const availableKeys = useMemo(
    () => new Set(services.filter((service) => service.available).map((service) => service.key)),
    [services],
  );

  useEffect(() => {
    let cancelled = false;
    api<{ services: ServiceCard[] }>("/api/services")
      .then((result) => {
        if (cancelled) return;
        setServices(result.services);
        setServicesStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setServicesStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const goToPlace = useCallback(
    (place: PlaceMatch) => {
      setSearchOpen(false);
      router.push(rideHrefForDropoff({ label: placeLabel(place), lat: place.latitude, lng: place.longitude }));
    },
    [router],
  );

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      return;
    }
    if (lookupStatus === "ready" && matches.length > 0) {
      goToPlace(matches[0]);
      return;
    }
    setSearchOpen(false);
    router.push(`/ride?dropoff=${encodeURIComponent(trimmed.slice(0, 160))}`);
  }

  function openAllServices() {
    setShowAllServices(true);
    window.requestAnimationFrame(() => {
      document.getElementById("all-services")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background" data-mireli-home>
      <main className="mx-auto w-full max-w-md flex-1 px-4 pb-10 pt-5 sm:max-w-2xl sm:px-6 lg:max-w-5xl">
        <header className="flex items-center justify-between gap-3">
          <Link
            href="/"
            aria-label="Mireli home"
            className="inline-flex min-h-11 items-center rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <MireliLogo size="md" />
          </Link>
          {signedIn && me ? (
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={accountOpen}
              aria-label="Your account"
              className="grid size-11 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow-sm transition-transform hover:scale-[1.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {initials(accountName || "M")}
            </button>
          ) : (
            <Link
              href="/login?next=/"
              aria-label="Sign in"
              className="grid size-11 place-items-center rounded-full border border-border bg-card text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <CircleUserRound className="size-5" aria-hidden />
            </Link>
          )}
        </header>

        <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
          <MapPin className="size-4 text-primary" aria-hidden /> Kenya
          <span className="ml-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-secondary-foreground">
            Countrywide
          </span>
        </p>
        <h1 className="mt-1.5 max-w-[16ch] text-[32px] font-extrabold leading-[1.08] tracking-tight text-foreground text-balance sm:text-4xl">
          Where are you going today?
        </h1>

        <form onSubmit={submitSearch} className="relative mt-5" role="search">
          <Label htmlFor="home-destination" className="sr-only">
            Destination
          </Label>
          <div className="flex h-14 items-center rounded-2xl border border-border bg-card shadow-sm transition-colors focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/15">
            <Search className="ml-4 size-5 shrink-0 text-muted-foreground" aria-hidden />
            <Input
              ref={inputRef}
              id="home-destination"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchOpen(true);
              }}
              onFocus={() => setSearchOpen(true)}
              placeholder="Enter your destination"
              autoComplete="off"
              maxLength={120}
              aria-controls="home-destination-suggestions"
              className="h-full flex-1 border-0 bg-transparent px-3 text-base font-medium shadow-none placeholder:text-muted-foreground/80 focus-visible:ring-0"
            />
            <button
              type="submit"
              aria-label="Find rides to this destination"
              className="mr-2 grid size-10 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {lookupStatus === "loading" && searchOpen ? (
                <Loader2 className="size-5 animate-spin" aria-hidden />
              ) : (
                <ArrowRight className="size-5" aria-hidden />
              )}
            </button>
          </div>
          {searchOpen && (
            <SuggestionList
              id="home-destination-suggestions"
              query={query}
              matches={matches}
              status={lookupStatus}
              error={lookupError}
              onPick={goToPlace}
            />
          )}
        </form>

        <div className="mt-7 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22.5rem)] lg:gap-8">
          <section aria-labelledby="explore-services-title">
            <div className="flex items-center justify-between gap-2">
              <h2 id="explore-services-title" className="text-lg font-bold tracking-tight">
                Explore services
              </h2>
              <button
                type="button"
                onClick={showAllServices ? () => setShowAllServices(false) : openAllServices}
                aria-expanded={showAllServices}
                aria-controls="all-services"
                className="min-h-10 rounded-lg px-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {showAllServices ? "Show less" : "View all"}
              </button>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-2.5 sm:gap-3">
              {TILES.map((tile) => {
                const Icon = tile.icon;
                const live = availableKeys.has(tile.key);
                const inner = (
                  <>
                    {live && (
                      <span className="absolute right-2 top-2 size-1.5 rounded-full bg-primary" aria-hidden />
                    )}
                    <Icon className="size-[22px]" strokeWidth={1.8} aria-hidden />
                    <span>{tile.label}</span>
                    {tile.planned && (
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Soon</span>
                    )}
                  </>
                );
                if (tile.action === "more") {
                  return (
                    <button
                      key={tile.key}
                      type="button"
                      onClick={openAllServices}
                      className={tileClass(true)}
                      aria-label="More services and availability"
                    >
                      {inner}
                    </button>
                  );
                }
                if (tile.planned || !tile.href) {
                  return (
                    <div
                      key={tile.key}
                      aria-disabled="true"
                      title={`${tile.label} is not open yet`}
                      className={tileClass(false)}
                    >
                      {inner}
                    </div>
                  );
                }
                return (
                  <Link
                    key={tile.key}
                    href={tile.href}
                    className={tileClass(true)}
                    aria-label={live ? `${tile.label} — available now` : tile.label}
                  >
                    {inner}
                  </Link>
                );
              })}
            </div>

            {showAllServices && (
              <div id="all-services" className="mt-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
                <h3 className="text-sm font-bold tracking-tight">All services &amp; availability</h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Live from the service catalogue. Only services that are approved, enabled and working
                  end-to-end can be booked.
                </p>
                {servicesStatus === "loading" && (
                  <p role="status" className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden /> Checking service availability…
                  </p>
                )}
                {servicesStatus === "error" && (
                  <p role="alert" className="mt-3 text-xs text-muted-foreground">
                    Service availability is temporarily unavailable. Please check again shortly.
                  </p>
                )}
                {servicesStatus === "ready" && services.length === 0 && (
                  <p className="mt-3 text-xs text-muted-foreground">No services are listed yet.</p>
                )}
                {servicesStatus === "ready" && services.length > 0 && (
                  <ul className="mt-3 divide-y divide-border">
                    {services.map((service) => (
                      <li key={service.key} className="flex items-start justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold">{service.name}</p>
                          <p className="text-xs text-muted-foreground">{service.description}</p>
                        </div>
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold",
                            service.available
                              ? "bg-secondary text-primary"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {serviceStatusText(service)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          <div className="space-y-6">
            <section aria-labelledby="plan-ahead-title" className="relative overflow-hidden rounded-3xl bg-[#164d3e] p-5 text-white shadow-sm sm:p-6">
              <TrainFront className="pointer-events-none absolute -bottom-3 -right-2 size-28 text-white/10" strokeWidth={1.4} aria-hidden />
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[#b9d8c9]">Plan ahead</p>
              <h2 id="plan-ahead-title" className="mt-1.5 text-2xl font-extrabold tracking-tight">
                From train to coast.
              </h2>
              <p className="mt-1 text-sm text-[#cfe4d6]">Book your SGR transfer before you travel.</p>
              <Link
                href="/sgr"
                className="relative mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-xl text-sm font-bold text-white underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                Book SGR transfer <ArrowRight className="size-4" aria-hidden />
              </Link>
            </section>

            <section aria-labelledby="saved-places-title">
              <div className="flex items-center justify-between gap-2">
                <h2 id="saved-places-title" className="text-lg font-bold tracking-tight">
                  Saved places
                </h2>
                <button
                  type="button"
                  onClick={() => setEditorOpen(true)}
                  className="min-h-10 rounded-lg px-1 text-sm font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  Edit
                </button>
              </div>
              <div className="mt-3 space-y-2.5">
                {(["home", "work"] as const).map((slot) => {
                  const place = slot === "home" ? homePlace : workPlace;
                  if (slot === "work" && !place) return null;
                  const copy = SLOT_COPY[slot];
                  const Icon = copy.icon;
                  const body = (
                    <>
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary text-secondary-foreground" aria-hidden>
                        <Icon className="size-[18px]" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-xs text-muted-foreground">{copy.title}</span>
                        <span className={cn("block truncate text-sm", place ? "font-semibold text-foreground" : "text-muted-foreground")}>
                          {place ? place.label : copy.prompt}
                        </span>
                      </span>
                      {place ? (
                        <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      ) : (
                        <span className="shrink-0 text-xs font-semibold text-primary">Set</span>
                      )}
                    </>
                  );
                  return place ? (
                    <Link
                      key={slot}
                      href={rideHrefForDropoff(place)}
                      className="flex min-h-16 items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 transition-colors hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {body}
                    </Link>
                  ) : (
                    <button
                      key={slot}
                      type="button"
                      onClick={() => setEditorOpen(true)}
                      className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-left transition-colors hover:border-primary/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                    >
                      {body}
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">Saved on this device only — never uploaded until you book.</p>
            </section>
          </div>
        </div>
      </main>

      <SiteNav />

      {signedIn && me && (
        <ProfileChip me={me} onRefresh={refresh} showTrigger={false} open={accountOpen} onOpenChange={setAccountOpen} />
      )}
      <SavedPlacesSheet open={editorOpen} onOpenChange={setEditorOpen} places={savedPlaces} />
    </div>
  );
}

function SavedPlacesSheet({
  open,
  onOpenChange,
  places,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  places: ReturnType<typeof useSavedPlaces>;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[90vh] overflow-y-auto bg-card">
        <SheetHeader>
          <SheetTitle className="text-xl">Saved places</SheetTitle>
          <SheetDescription>
            Stored privately on this device. A saved place prefills your destination when you book a ride.
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-6">
          {(["home", "work"] as const).map((slot) => (
            <SavedPlaceSlotEditor key={slot} slot={slot} place={savedPlaceFor(places, slot)} />
          ))}
          <Button className="w-full" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function SavedPlaceSlotEditor({
  slot,
  place,
}: {
  slot: SavedPlaceSlot;
  place: ReturnType<typeof savedPlaceFor>;
}) {
  const copy = SLOT_COPY[slot];
  const [query, setQuery] = useState("");
  const searching = query.trim().length >= 3;
  const { matches, status, error } = usePlaceSearch(query);

  function pick(match: PlaceMatch) {
    savePlace({ slot, label: placeLabel(match), lat: match.latitude, lng: match.longitude });
    setQuery("");
  }

  let suggestionContent: ReactNode = null;
  if (searching) {
    if (status === "loading") {
      suggestionContent = (
        <p role="status" className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Searching places across Kenya…
        </p>
      );
    } else if (status === "error" && error) {
      suggestionContent = <p role="alert" className="px-3 py-2 text-xs text-muted-foreground">{error}</p>;
    } else if (status === "ready" && matches.length > 0) {
      suggestionContent = (
        <ul className="divide-y divide-border" aria-label={`${copy.title} suggestions`}>
          {matches.map((match) => (
            <li key={match.id}>
              <button
                type="button"
                onClick={() => pick(match)}
                className="flex min-h-11 w-full items-start gap-2 px-3 py-2 text-start text-sm hover:bg-secondary/60"
              >
                <MapPin className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{match.name}</span>
                  {match.detail && <span className="block truncate text-xs text-muted-foreground">{match.detail}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      );
    }
  }

  return (
    <div className="rounded-2xl border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold">{copy.title}</p>
        {place && (
          <button
            type="button"
            onClick={() => removePlace(slot)}
            className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden /> Remove
          </button>
        )}
      </div>
      {place ? (
        <p className="mt-1 truncate text-sm text-muted-foreground">{place.label}</p>
      ) : (
        <div className="mt-2">
          <Label htmlFor={`saved-${slot}`} className="sr-only">
            Search {copy.title} address
          </Label>
          <Input
            id={`saved-${slot}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={copy.prompt}
            autoComplete="off"
            maxLength={120}
            className="min-h-11"
          />
          {suggestionContent && (
            <div className="mt-2 overflow-hidden rounded-xl border border-border bg-card">
              {suggestionContent}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
