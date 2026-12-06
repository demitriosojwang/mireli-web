import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Compass, LifeBuoy, MapPinOff } from "lucide-react";
import { MIRELI_SUPPORT_PHONE_E164 } from "@/lib/support";

export const metadata: Metadata = {
  title: "Page not found · Mi-Reli",
  description: "That page is not part of Mi-Reli. Head back to the SGR planner or contact support.",
};

/** Custom 404 — every unmatched URL lands here inside the app shell. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-background px-5 py-14">
      <div className="w-full max-w-lg rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
        <div className="flex items-center gap-3">
          <img src="/mireli-logo.jpeg" alt="Mi-Reli" width={44} height={44} className="rounded-xl" />
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Mi-Reli</p>
            <p className="text-xs text-muted-foreground">SGR connections made simpler</p>
          </div>
        </div>

        <div className="mt-7 flex items-center gap-3">
          <span className="grid size-11 place-items-center rounded-full bg-secondary text-primary">
            <MapPinOff className="size-5" aria-hidden />
          </span>
          <p className="font-mono text-sm font-semibold text-muted-foreground">404</p>
        </div>

        <h1 className="mt-4 text-2xl font-semibold leading-tight">This stop is not on the route</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          The page you asked for does not exist, or the ride link has expired. Nothing was booked
          or charged from this page.
        </p>

        <div className="mt-6 grid gap-2">
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-between gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
          >
            Plan an SGR ride
            <ArrowRight className="size-4" aria-hidden />
          </Link>
          <div className="grid gap-2 sm:grid-cols-2">
            <Link
              href="/airport-transfers"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-medium transition hover:bg-secondary"
            >
              <Compass className="size-4 text-muted-foreground" aria-hidden />
              Airport rides
            </Link>
            <a
              href={`tel:${MIRELI_SUPPORT_PHONE_E164}`}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-medium transition hover:bg-secondary"
            >
              <LifeBuoy className="size-4 text-muted-foreground" aria-hidden />
              Call support
            </a>
          </div>
        </div>

        <p className="mt-5 text-[11px] leading-relaxed text-muted-foreground">
          Looking for a booking? Open the link in your ticket email, or call support with your
          booking reference.
        </p>
      </div>
    </main>
  );
}
