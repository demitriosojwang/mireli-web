import { cn } from "@/lib/utils";

type LogoSize = "sm" | "md" | "lg";

const MARK_HEIGHT: Record<LogoSize, string> = {
  sm: "h-7",
  md: "h-9",
  lg: "h-12",
};

const WORDMARK_SIZE: Record<LogoSize, string> = {
  sm: "text-base",
  md: "text-[22px]",
  lg: "text-2xl",
};

/**
 * The official Mireli "M" mark from public/mireli-mark.png — a transparent
 * asset cropped from the brand logo with its own padding, so it sits on the
 * page as a mark rather than being crammed into a rounded-square tile.
 */
export function MireliMark({ size = "md", className }: { size?: LogoSize; className?: string }) {
  return (
    <img
      src="/mireli-mark.png"
      alt="Mireli"
      draggable={false}
      className={cn("w-auto shrink-0 select-none", MARK_HEIGHT[size], className)}
    />
  );
}

/**
 * Official Mireli lockup: the brand mark plus the "Mireli" wordmark in the
 * logo's navy (#032e51). Used by the passenger home and booking headers.
 */
export function MireliLogo({
  size = "md",
  showWordmark = true,
  light = false,
  className,
}: {
  size?: LogoSize;
  showWordmark?: boolean;
  light?: boolean;
  className?: string;
}) {
  if (!showWordmark) return <MireliMark size={size} className={className} />;
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <img
        src="/mireli-mark.png"
        alt=""
        aria-hidden="true"
        draggable={false}
        className={cn("w-auto shrink-0 select-none", MARK_HEIGHT[size])}
      />
      <span
        className={cn(
          "font-extrabold leading-none tracking-tight",
          WORDMARK_SIZE[size],
          light ? "text-primary-foreground" : "text-[#032e51]",
        )}
      >
        Mireli
      </span>
    </span>
  );
}

/** Backwards-compatible alias used by older screens. */
export function Logo({ size = "md", light = false }: { size?: LogoSize; light?: boolean }) {
  return <MireliLogo size={size} light={light} />;
}
