// Shared loaders for the dispatch room's three live panels: safety feed,
// fresh fleet fixes, and train statuses. Used by both the admin REST routes
// (page load, manual refresh) and the SSE stream (deltas), so the shapes stay
// identical whichever path delivers them.

import { db } from '@/lib/db';
import { getFreshFixes } from '@/lib/feeder/position-store';
import type { VehicleFix } from '@/lib/feeder/position-store';

/** Admin safety feed: unresolved events enriched with call-back contact. */
export async function loadSafetyFeed() {
  const events = await db.safetyEvent.findMany({
    where: { status: { not: 'resolved' } },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  // Dispatch needs a call-back number. Resolve the reporter's phone from the
  // user record (and their booking's passenger phone as a fallback) — admin-
  // gated feed, so exposing contact data here is the point.
  const reporterIds = Array.from(new Set(events.map(e => e.reportedBy).filter(Boolean)));
  const bookingIds = Array.from(new Set(events.map(e => e.bookingId).filter((x): x is string => Boolean(x))));

  type ReporterRow = { id: string; phone: string | null; email: string | null; name: string };
  type BookingPhoneRow = { id: string; passengerPhone: string | null };
  let users: ReporterRow[] = [];
  let bookings: BookingPhoneRow[] = [];
  if (reporterIds.length) {
    users = await db.user.findMany({
      where: { id: { in: reporterIds } },
      select: { id: true, phone: true, email: true, name: true },
    });
  }
  if (bookingIds.length) {
    bookings = await db.booking.findMany({
      where: { id: { in: bookingIds } },
      select: { id: true, passengerPhone: true },
    });
  }
  const userById = new Map<string, ReporterRow>(users.map(u => [u.id, u]));
  const bookingById = new Map<string, BookingPhoneRow>(bookings.map(b => [b.id, b]));

  return events.map(e => {
    const u = userById.get(e.reportedBy);
    const booking = e.bookingId ? bookingById.get(e.bookingId) : undefined;
    const reporterPhone = booking?.passengerPhone ?? u?.phone ?? u?.email ?? null;
    return { ...e, reporterPhone, reporterName: u?.name ?? null };
  });
}

/** Fresh fleet fixes (TTL-bounded) for the corridor map. */
export async function loadFleetFixes(): Promise<VehicleFix[]> {
  return getFreshFixes();
}

/** Current train statuses from the DB schedule. */
export async function loadTrainStatuses() {
  return db.trainSchedule.findMany({ orderBy: { time: 'asc' } });
}
