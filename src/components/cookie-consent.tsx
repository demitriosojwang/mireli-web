"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

const STORAGE_KEY = "mireli_cookie_consent_v1";

type Consent = "essential" | "accepted";

/**
 * One-time cookie notice. Mi-Reli sets only essential cookies and local
 * storage (session, saved places, service worker) and runs no advertising or
 * third-party tracking, so there is nothing optional to opt into; this records
 * that the notice was read and links to the Cookie Policy.
 */
export function CookieConsent() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      let stored: string | null = null;
      try {
        stored = window.localStorage.getItem(STORAGE_KEY);
      } catch {
        // Storage may be blocked; show the notice once per page load.
      }
      if (stored !== "accepted") setVisible(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) return null;

  function accept(value: Consent) {
    try {
      window.localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Best effort only; the notice still closes.
    }
    setVisible(false);
  }

  return (
    <aside
      role="region"
      aria-label="Cookie notice"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-w-2xl rounded-2xl border bg-card p-4 text-sm shadow-lg sm:inset-x-4"
      style={{ marginBottom: "env(safe-area-inset-bottom)" }}
    >
      <p className="font-semibold text-foreground">Cookies on Mi-Reli</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        We use only essential cookies and local storage to keep you signed in and your booking working.
        No advertising or third-party trackers. Read the{" "}
        <Link href="/cookies" className="text-primary underline underline-offset-2">Cookie Policy</Link>.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => accept("accepted")}
          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          Got it
        </button>
        <button
          type="button"
          onClick={() => accept("essential")}
          className="rounded-lg px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Essential only
        </button>
      </div>
    </aside>
  );
}
