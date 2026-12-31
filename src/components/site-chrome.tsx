"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CircleUserRound, House, Info, Ticket } from "lucide-react";
import { api, useMe, type Me } from "@/lib/client";
import { ProfileChip, SignInLink, initials } from "@/components/app/profile-chip";
import { MireliMark } from "@/components/logo";
import { cn } from "@/lib/utils";

/**
 * The official Mireli mark, unboxed — it keeps its own whitespace from the
 * logo art rather than being cropped into a rounded-square tile.
 */
export function LogoTile({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const dims = size === "lg" ? "h-16" : size === "sm" ? "h-6" : "h-8";
  return <MireliMark className={dims} />;
}

/**
 * App header — sticky, blurred, phone-width. Logo tile + wordmark + subtitle
 * + Info button. Matches the original app chrome. No auth in the flow —
 * the platform starts a guest session silently on first visit.
 */
export function SiteHeader({
  subtitle = "Passenger rides",
  showAccount = true,
}: {
  subtitle?: string;
  /** False when the page also renders the bottom nav, which owns Account/sign-in. */
  showAccount?: boolean;
}) {
  const [aboutOpen, setAboutOpen] = useState(false);
  const { me, refresh } = useMe();
  // Login is optional: the link appears only for guests who have not claimed
  // an account. Signed-in passengers never see it.
  const showSignIn = !!me && (!me.passenger || me.passenger.isGuest);

  return (
    <header
      className="sticky top-0 z-30 border-b border-border/60 bg-background/90 backdrop-blur-md supports-[backdrop-filter]:bg-background/75"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="mx-auto flex w-full max-w-md items-center justify-between px-4 py-2.5 sm:max-w-2xl sm:px-6 lg:max-w-4xl xl:max-w-5xl">
        <div className="flex items-center gap-2.5">
          <Link href="/" aria-label="Mireli home">
            <LogoTile />
          </Link>
          <div className="leading-tight">
            <div className="text-base font-bold tracking-tight text-foreground">Mireli</div>
            <div className="-mt-0.5 text-[10px] tracking-wide text-muted-foreground">{subtitle}</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {showAccount && (
            me?.passenger && !me.passenger.isGuest ? (
              <ProfileChip me={me} onRefresh={refresh} />
            ) : (
              showSignIn && <SignInLink />
            )
          )}
          <button
            onClick={() => setAboutOpen(true)}
            className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-accent-foreground"
            aria-label="About Mireli"
          >
            <Info className="h-4 w-4" />
          </button>
        </div>
      </div>
      <AboutSheet open={aboutOpen} onOpenChange={setAboutOpen} />
    </header>
  );
}

/**
 * Passenger bottom navigation — the three places a passenger needs:
 * Home (discover services), Trips (bookings) and Account. The account item
 * opens the profile sheet once signed in; guests go straight to sign in.
 */
export function SiteNav() {
  const pathname = usePathname();
  const { me, refresh } = useMe();
  const [accountOpen, setAccountOpen] = useState(false);
  const signedIn = !!me?.passenger && !me.passenger.isGuest;
  const name = me?.passenger?.name || me?.session?.name || "";
  const items = [
    { href: "/", label: "Home", icon: House, active: pathname === "/" },
    {
      href: "/bookings",
      label: "Trips",
      icon: Ticket,
      active: pathname === "/bookings" || pathname.startsWith("/bookings/"),
    },
  ];
  const itemClass = (active: boolean) =>
    cn(
      "flex min-h-14 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-1.5 text-center text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
      active ? "text-primary" : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
    );

  return (
    <>
      <div
        className="sticky bottom-0 z-30 mt-auto border-t border-border/70 bg-card/95 backdrop-blur-md supports-[backdrop-filter]:bg-card/80"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <nav aria-label="Primary" className="mx-auto grid w-full max-w-md grid-cols-3 gap-1 px-3 py-1.5 sm:max-w-2xl sm:px-6 lg:max-w-4xl xl:max-w-5xl">
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              className={itemClass(item.active)}
            >
              <span
                className={cn(
                  "grid size-7 place-items-center rounded-full",
                  item.active && "bg-secondary text-primary",
                )}
                aria-hidden
              >
                <item.icon className="size-[18px]" />
              </span>
              {item.label}
            </Link>
          ))}
          {signedIn ? (
            <button
              type="button"
              onClick={() => setAccountOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={accountOpen}
              className={cn(itemClass(accountOpen), "cursor-pointer")}
            >
              <span className="grid size-7 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground" aria-hidden>
                {initials(name || "M")}
              </span>
              Account
            </button>
          ) : (
            <Link href={`/login?next=${encodeURIComponent(pathname || "/")}`} className={itemClass(false)}>
              <span className="grid size-7 place-items-center rounded-full" aria-hidden>
                <CircleUserRound className="size-[18px]" />
              </span>
              Account
            </Link>
          )}
        </nav>
      </div>

      {me && signedIn && (
        <AccountSheetHost open={accountOpen} onOpenChange={setAccountOpen} me={me} onRefresh={refresh} />
      )}
    </>
  );
}

/** Reuses the profile sheet content for the nav Account pill. */
function AccountSheetHost({ open, onOpenChange, me, onRefresh }: { open: boolean; onOpenChange: (v: boolean) => void; me: Me; onRefresh: () => void }) {
  return <ProfileChip me={me} onRefresh={onRefresh} showTrigger={false} open={open} onOpenChange={onOpenChange} />;
}

export function SiteFooter({ airportTransfers = false }: { airportTransfers?: boolean } = {}) {
  return (
    <footer
      className="mt-auto border-t bg-background/95 backdrop-blur"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="mx-auto w-full max-w-md px-4 py-2 text-center text-[10px] text-muted-foreground sm:max-w-2xl sm:px-6 lg:max-w-4xl xl:max-w-5xl">
        {airportTransfers ? "Mireli · Kenya" : "Mireli · Kenya · availability is confirmed before checkout"}
        <div className="mt-1 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <SupportEmailLink />
          <Link href="/terms" className="underline underline-offset-2">Terms</Link>
          <Link href="/privacy" className="underline underline-offset-2">Privacy</Link>
          <Link href="/cookies" className="underline underline-offset-2">Cookies</Link>
          <Link href="/refunds" className="underline underline-offset-2">Refunds</Link>
        </div>
      </div>
    </footer>
  );
}

const SUPPORT_EMAIL = "mirelisgr001@gmail.com";
const SUPPORT_EMAIL_CLASS = {
  footer: "underline underline-offset-2",
  help: "mt-2 inline-block text-xs font-medium text-primary underline",
} as const;

/** Cloudflare's email rewriting changes SSR markup before React can hydrate it. */
export function SupportEmailLink({ variant = "footer" }: { variant?: keyof typeof SUPPORT_EMAIL_CLASS }) {
  const className = SUPPORT_EMAIL_CLASS[variant];
  return (
    <span
      className="contents"
      dangerouslySetInnerHTML={{
        __html: `<!--email_off--><a href="mailto:${SUPPORT_EMAIL}" class="${className}">${SUPPORT_EMAIL}</a><!--/email_off-->`,
      }}
    />
  );
}

function AboutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[90vh] overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="text-xl">About Mireli</SheetTitle>
          <SheetDescription>
            Book SGR transfers, airport rides and city rides with Mireli. You only see a service
            once it is open and taking bookings.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-4 px-4 pb-6 text-sm">
          <section className="space-y-1.5">
            <h3 className="text-base font-semibold">Booking</h3>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Choose your stops, date and time. Only routes with an approved driver and an open departure can be booked.</li>
              <li>You see the full fare and the pickup or drop-off option before you pay.</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-base font-semibold">Fares</h3>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Shared rides: listed stage fare plus a KSh 50 Mireli fee per booked seat.</li>
              <li>Motorbike rides: listed per-ride fare plus a KSh 100 fee.</li>
              <li>Charters: vehicle capacity × (driver fare per seat + KSh 50 Mireli fee).</li>
            </ul>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-base font-semibold">Payment and cancellations</h3>
            <p className="text-xs text-muted-foreground">
              Pay by M-Pesa at checkout. A booking is confirmed only after the payment provider
              confirms it. Never send payment directly to a driver.
            </p>
          </section>

          <Button className="w-full" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
