import Image from "next/image";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { VehicleCategory } from "@/lib/vehicle-types";

/**
 * The generated vehicle illustrations (/vehicles/*.webp) — the same artwork
 * used in the SGR vehicle picker. Reused wherever a ride or vehicle is chosen
 * or shown (SGR picker, Mireli Ride option, driver card) so car selection
 * looks the same everywhere in the app.
 */
export function VehicleIllustration({
  category,
  dimmed = false,
  className,
}: {
  category: VehicleCategory;
  dimmed?: boolean;
  className?: string;
}) {
  return (
    <Image
      src={`/vehicles/${category}.webp`}
      alt=""
      width={192}
      height={132}
      className={cn("h-auto w-full object-contain", dimmed && "opacity-55 grayscale", className)}
    />
  );
}

/**
 * Bolt/Uber-style option row: vehicle illustration, name, capacity/type line
 * and the price (or an address-quote marker) aligned to the right.
 */
export function VehicleOptionCard({
  category,
  name,
  meta,
  detail,
  price,
  pricePrefix,
  priceNote,
  estimate,
  selected = false,
  disabled = false,
  onSelect,
  divider,
  className,
}: {
  category: VehicleCategory;
  name: string;
  meta?: ReactNode;
  detail?: ReactNode;
  price?: ReactNode;
  pricePrefix?: ReactNode;
  priceNote?: ReactNode;
  estimate?: { title: ReactNode; detail: ReactNode };
  selected?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /** Thin separator under an unselected row (used in the SGR list). */
  divider?: boolean;
  className?: string;
}) {
  const available = !disabled;
  const classes = cn(
    "relative grid min-h-[5.75rem] w-full grid-cols-[clamp(3.35rem,19vw,5.75rem)_minmax(0,1fr)_auto] items-center gap-2 rounded-xl border-2 border-transparent px-1.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary motion-reduce:transition-none sm:gap-3 sm:px-2.5",
    selected && available ? "border-primary bg-primary/5" : available ? "enabled:hover:bg-secondary/60" : undefined,
    divider && !selected && "after:pointer-events-none after:absolute after:inset-x-2 after:bottom-[-2px] after:left-[23%] after:h-px after:bg-border/70",
    className,
  );

  const content = (
    <>
      <VehicleIllustration category={category} dimmed={!available} />
      <span className="min-w-0">
        <span className="block break-words text-base font-semibold leading-tight sm:text-lg">{name}</span>
        {meta && <span className="mt-1 block text-xs leading-snug text-muted-foreground">{meta}</span>}
        {detail && <span className="block text-xs leading-snug text-muted-foreground">{detail}</span>}
      </span>
      {available && (estimate || price !== undefined) && (
        <span className="whitespace-nowrap text-right">
          {!estimate && pricePrefix && <span className="block text-xs text-muted-foreground">{pricePrefix}</span>}
          {estimate ? (
            <>
              <span className="block text-sm font-semibold leading-tight">{estimate.title}</span>
              <span className="block text-xs text-muted-foreground">{estimate.detail}</span>
            </>
          ) : (
            <>
              <span className="block text-base font-bold leading-tight tabular-nums sm:text-lg">{price}</span>
              {priceNote && <span className="block text-xs text-muted-foreground">{priceNote}</span>}
            </>
          )}
        </span>
      )}
    </>
  );

  if (!onSelect) {
    return (
      <div className={classes} aria-disabled={!available || undefined}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={!available}
      aria-pressed={available ? selected : undefined}
      onClick={onSelect}
      className={classes}
    >
      {content}
    </button>
  );
}
