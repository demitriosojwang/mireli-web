import { cn } from "@/lib/utils";

type LogoSize = "sm" | "md" | "lg";

const MARK_SIZE: Record<LogoSize, string> = {
  sm: "size-8 rounded-lg",
  md: "size-10 rounded-xl",
  lg: "size-12 rounded-2xl",
};

const WORDMARK_SIZE: Record<LogoSize, string> = {
  sm: "text-base",
  md: "text-[22px]",
  lg: "text-2xl",
};

// The official asset (public/mireli-logo.jpeg) is a square with whitespace
// around the mark. These offsets crop just the "M" mark (x 20.2%–80.1%,
// y 16.2%–65.4%) into a square tile, the same way the app icon is framed.
const MARK_IMAGE_STYLE = { width: "155%", left: "-27.7%", top: "-13.2%" } as const;

/** The official Mireli "M" mark, cropped from the brand logo. */
export function MireliMark({ size = "md", className }: { size?: LogoSize; className?: string }) {
  return (
    <span
      className={cn(
        "relative shrink-0 select-none overflow-hidden bg-white shadow-sm ring-1 ring-black/5",
        MARK_SIZE[size],
        className,
      )}
    >
      <img
        src="/mireli-logo.jpeg"
        alt="Mireli"
        draggable={false}
        className="pointer-events-none absolute max-w-none"
        style={MARK_IMAGE_STYLE}
      />
    </span>
  );
}

/**
 * Official Mireli lockup: the brand mark from public/mireli-logo.jpeg plus
 * the "Mireli" wordmark in the logo's navy. Used by the passenger home and
 * booking headers.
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
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <span
        className={cn(
          "relative shrink-0 select-none overflow-hidden bg-white shadow-sm ring-1 ring-black/5",
          MARK_SIZE[size],
        )}
      >
        <img
          src="/mireli-logo.jpeg"
          alt=""
          aria-hidden="true"
          draggable={false}
          className="pointer-events-none absolute max-w-none"
          style={MARK_IMAGE_STYLE}
        />
      </span>
      <span
        className={cn(
          "font-extrabold leading-none tracking-tight",
          WORDMARK_SIZE[size],
          light ? "text-primary-foreground" : "text-[#002850]",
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
