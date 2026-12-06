"use client";

import { useState } from "react";
import Image from "next/image";
import { ArrowRight, ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ksh } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { VehicleCategory } from "@/lib/vehicle-types";

export interface SgrVehicleChoice {
  id: string;
  cabType: string;
  capacity: number | null;
  category: VehicleCategory;
  seatsLeft: number;
  fare: number | null;
  unit: "seat" | "ride";
  from: boolean;
  singlePassenger: boolean;
}

const sorts = [
  { id: "recommended", label: "Recommended" },
  { id: "cheaper", label: "Cheaper" },
  { id: "seats", label: "Most seats" },
] as const;

function VehicleRow({ choice, selected, onSelect, estimate }: {
  choice: SgrVehicleChoice;
  selected?: boolean;
  onSelect?: () => void;
  estimate: boolean;
}) {
  const available = choice.fare !== null;
  return (
    <button
      type="button"
      disabled={!available}
      aria-pressed={available ? Boolean(selected) : undefined}
      onClick={onSelect}
      className={cn(
        "relative grid min-h-[5.75rem] w-full grid-cols-[clamp(3.35rem,19vw,5.75rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border-2 border-transparent px-1.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#087469] motion-reduce:transition-none sm:gap-3 sm:px-2.5",
        selected && available ? "border-[#087469] bg-[#087469]/5" : "enabled:hover:bg-slate-50",
        !selected && "after:pointer-events-none after:absolute after:inset-x-2 after:bottom-[-2px] after:left-[23%] after:h-px after:bg-border/70",
      )}
    >
      <Image
        src={`/vehicles/${choice.category}.webp`}
        alt=""
        width={192}
        height={132}
        className={cn("h-auto w-full object-contain", !available && "opacity-55 grayscale")}
      />
      <span className="min-w-0">
        <span className="block break-words text-base font-semibold leading-tight sm:text-lg">{choice.cabType}</span>
        <span className="mt-1 block text-xs leading-snug text-muted-foreground">
          {available
            ? choice.unit === "seat"
              ? `${choice.seatsLeft} left · ${choice.capacity} seats`
              : choice.singlePassenger ? "1 passenger" : `Up to ${choice.capacity} passengers`
            : "Unavailable"}
        </span>
        {available && <span className="block text-xs leading-snug text-muted-foreground">{choice.unit === "seat" ? "Shared ride" : "Private ride"}</span>}
      </span>
      {available && (
        <span className="whitespace-nowrap text-right">
          {!estimate && choice.from && <span className="block text-xs text-muted-foreground">From</span>}
          {estimate ? (
            <>
              <span className="block text-sm font-semibold leading-tight">Address quote</span>
              <span className="block text-xs text-muted-foreground">shown before payment</span>
            </>
          ) : (
            <>
              <span className="block text-base font-bold leading-tight tabular-nums sm:text-lg">{ksh(choice.fare)}</span>
              <span className="block text-xs text-muted-foreground">per {choice.unit}</span>
            </>
          )}
        </span>
      )}
    </button>
  );
}

export function SgrVehiclePicker({ choices, selectedId, onSelect, onEdit, onRefresh, onTomorrow, otherRoutes, onOtherRoute, status, estimate, headingVisible = true }: {
  choices: SgrVehicleChoice[];
  selectedId: string | null;
  onSelect: (choice: SgrVehicleChoice) => void;
  onEdit: () => void;
  onRefresh: () => void;
  onTomorrow?: () => void;
  otherRoutes: { id: string; name: string }[];
  onOtherRoute: (routeName: string) => void;
  status: "departure" | "loading" | "error" | "ready";
  estimate: boolean;
  headingVisible?: boolean;
}) {
  const [sort, setSort] = useState<(typeof sorts)[number]["id"]>("recommended");
  const available = choices.filter((choice) => choice.fare !== null);
  const unavailable = choices.filter((choice) => choice.fare === null);
  if (sort === "cheaper") {
    // Compare like units within each pricing group.
    available.sort((a, b) => a.unit.localeCompare(b.unit) || (a.fare ?? 0) - (b.fare ?? 0));
  } else if (sort === "seats") {
    available.sort((a, b) => b.seatsLeft - a.seatsLeft);
  }

  return (
    <section className="space-y-2" aria-labelledby="sgr-vehicle-options">
      <h2 id="sgr-vehicle-options" className={headingVisible ? "text-lg font-semibold tracking-tight" : "sr-only"}>{headingVisible ? "Choose your vehicle" : "Available vehicle options"}</h2>
      {status === "loading" ? (
        <div role="status" aria-label="Checking vehicle availability" className="divide-y">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex h-[5.75rem] items-center gap-3 px-2 motion-safe:animate-pulse">
              <div className="h-12 w-16 rounded-lg bg-muted" />
              <div className="h-9 w-24 rounded-md bg-muted" />
              <div className="ml-auto h-6 w-14 rounded-md bg-muted" />
            </div>
          ))}
        </div>
      ) : status !== "ready" || !available.length ? (
        <div className="border-y py-3">
          <p role={status === "error" ? "alert" : "status"} className="text-sm text-muted-foreground">
            {status === "departure" ? "Choose a train to see available vehicles."
              : status === "error" ? "Availability could not load. Check your connection and try again."
              : "No bookable vehicles serve this stop for the selected departure."}
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            {status === "ready" && onTomorrow && <Button type="button" className="min-h-11" onClick={onTomorrow}>Check tomorrow</Button>}
            {status !== "error" && <Button type="button" variant="ghost" className="min-h-11 px-2 text-primary" onClick={onEdit}>Edit journey</Button>}
            {status !== "departure" && <Button type="button" variant="ghost" className="min-h-11 px-2 text-primary" onClick={onRefresh}>Refresh availability</Button>}
          </div>
          {status === "ready" && otherRoutes.length > 0 && (
            <div className="mt-2">
              <p className="text-sm text-muted-foreground">This departure has rides on {otherRoutes.length === 1 ? "another route" : "other routes"}.</p>
              <div className="mt-1 flex flex-wrap gap-2">
                {otherRoutes.map(({ id, name }) => (
                  <Button key={id} type="button" variant="outline" className="min-h-11" onClick={() => onOtherRoute(name)}>
                    {name.replace(/^Mombasa Terminus\s*[·↔–—-]\s*/, "")}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-1.5" role="group" aria-label="Sort vehicles">
            {sorts.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                aria-pressed={sort === id}
                onClick={() => setSort(id)}
                className="my-0.5 min-h-11 rounded-full bg-slate-100 px-3 text-xs font-semibold text-slate-600 transition-colors hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground motion-reduce:transition-none"
              >
                {label}
              </button>
            ))}
          </div>
          {sort === "cheaper" && available.some(({ unit }) => unit === "ride") && available.some(({ unit }) => unit === "seat") && (
            <p className="text-xs text-muted-foreground">Lowest fare first within each pricing unit.</p>
          )}
          <div role="group" aria-label="Available vehicle types">
            {available.map((choice) => (
              <VehicleRow key={choice.id} choice={choice} selected={choice.id === selectedId} onSelect={() => onSelect(choice)} estimate={estimate} />
            ))}
          </div>
          {!!unavailable.length && (
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between text-sm font-medium [&::-webkit-details-marker]:hidden">
                Other vehicle options
                <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
              </summary>
              {unavailable.map((choice) => <VehicleRow key={choice.id} choice={choice} estimate={false} />)}
            </details>
          )}
        </>
      )}
    </section>
  );
}

export function SgrBookingAction({ summary, total, estimate, busy, onContinue, disabled }: {
  summary: string;
  total: number | null;
  estimate: boolean;
  busy: boolean;
  disabled: boolean;
  onContinue: () => void;
}) {
  return (
    <aside data-sgr-booking-action aria-label="Booking action" className="sticky inset-x-0 bottom-0 z-30 border-t bg-card pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto grid max-w-md gap-1.5 px-4 py-2 sm:max-w-2xl lg:max-w-5xl lg:grid-cols-[1fr_auto] lg:items-center">
        <div className="flex min-w-0 items-baseline justify-between gap-2 lg:justify-start lg:gap-4" role="status">
          <span className="min-w-0 break-words text-xs font-medium text-muted-foreground sm:text-sm">{summary}</span>
          {total !== null && <strong className="shrink-0 text-base tabular-nums">{estimate && <span className="mr-1 text-xs font-normal text-muted-foreground">From</span>}{ksh(total)}</strong>}
        </div>
        <Button type="button" className="min-h-[3.25rem] w-full rounded-xl bg-[#087469] text-sm font-semibold text-white hover:bg-[#075f56] lg:w-60" disabled={disabled || busy} onClick={onContinue}>
          {busy ? <><Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> Preparing review…</>
            : <>Continue to review <ArrowRight aria-hidden /></>}
        </Button>
      </div>
    </aside>
  );
}
