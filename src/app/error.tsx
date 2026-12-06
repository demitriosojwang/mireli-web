"use client";

import { useEffect } from "react";
import Link from "next/link";
import { RotateCw, TriangleAlert } from "lucide-react";
import { MIRELI_SUPPORT_PHONE_E164 } from "@/lib/support";

/**
 * Route-level failure state. Payment and booking writes are server-confirmed
 * before the UI claims anything, so a crash here never means "maybe booked" —
 * the copy says that plainly and offers the one safe action: retry.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // The digest identifies this render server-side; no passenger data here.
    console.error("page error", { digest: error.digest });
  }, [error.digest]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-background px-5 py-14">
      <div role="alert" className="w-full max-w-lg rounded-2xl border bg-card p-6 shadow-sm sm:p-8">
        <div className="flex items-center gap-3">
          <img src="/mireli-logo.jpeg" alt="Mi-Reli" width={44} height={44} className="rounded-xl" />
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-primary">Mi-Reli</p>
        </div>

        <span className="mt-7 grid size-11 place-items-center rounded-full bg-destructive/10 text-destructive">
          <TriangleAlert className="size-5" aria-hidden />
        </span>
        <h1 className="mt-4 text-2xl font-semibold leading-tight">This page hit a snag</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          The screen could not load. Your booking and payment records are stored on our side, so
          nothing is lost — try again, and if it keeps failing call support with your reference.
        </p>

        <div className="mt-6 grid gap-2">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground transition hover:opacity-90"
          >
            <RotateCw className="size-4" aria-hidden />
            Try again
          </button>
          <div className="grid gap-2 sm:grid-cols-2">
            <Link
              href="/"
              className="inline-flex min-h-11 items-center justify-center rounded-xl border px-4 text-sm font-medium transition hover:bg-secondary"
            >
              Back to planner
            </Link>
            <a
              href={`tel:${MIRELI_SUPPORT_PHONE_E164}`}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border px-4 text-sm font-medium transition hover:bg-secondary"
            >
              Call support
            </a>
          </div>
        </div>

        {error.digest && (
          <p className="mt-5 font-mono text-[11px] text-muted-foreground">Reference: {error.digest}</p>
        )}
      </div>
    </main>
  );
}
