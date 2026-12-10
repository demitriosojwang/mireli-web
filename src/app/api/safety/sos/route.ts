import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession, requireRole, canTouchBooking } from '@/lib/server-auth';
import { sanitizeInput } from '@/lib/feeder/security';
import { publishDispatch } from '@/lib/feeder/dispatch-bus';
import { loadSafetyFeed } from '@/lib/feeder/dispatch-feed';

export const dynamic = 'force-dynamic';

/** A reporter with an open event waits this long before filing another one. */
export const SOS_DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

/**
 * POST /api/safety/sos — raise an emergency event.
 * Body: { bookingId?, kind?, note?, lat?, lng? }
 * Vehicle identity (plate) comes from the caller's own booking — never the client.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  const session = auth.session;

  try {
    const body = await req.json().catch(() => ({}));
    const bookingId = typeof body?.bookingId === 'string' ? body.bookingId : null;
    const kind = ['sos', 'accident', 'harassment', 'other'].includes(body?.kind) ? body.kind : 'sos';
    const note = typeof body?.note === 'string' ? sanitizeInput(body.note).slice(0, 500) : null;
    const lat = typeof body?.lat === 'number' && Number.isFinite(body.lat) ? body.lat : null;
    const lng = typeof body?.lng === 'number' && Number.isFinite(body.lng) ? body.lng : null;

    // Spam guard: collapse repeated taps into one open event. Once dispatch
    // resolves (or the window passes) the same reporter can file again.
    const recentOpen = await db.safetyEvent.findFirst({
      where: { reportedBy: session.user.id, status: 'open' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true },
    });
    if (recentOpen && Date.now() - recentOpen.createdAt.getTime() < SOS_DUPLICATE_WINDOW_MS) {
      return NextResponse.json(
        { error: 'Emergency already open — dispatch has it.', existingEventId: recentOpen.id },
        { status: 429 },
      );
    }

    let plateNumber: string | null = null;
    if (bookingId) {
      const booking = await db.booking.findUnique({
        where: { id: bookingId },
        select: { userId: true, passengerPhone: true, vehicle: { select: { plateNumber: true } } },
      });
      if (!booking || !canTouchBooking(session, booking)) {
        return NextResponse.json(
          { error: 'You can only file an emergency on your own booking' },
          { status: 403 },
        );
      }
      plateNumber = booking.vehicle?.plateNumber ?? null;
    }

    const event = await db.safetyEvent.create({
      data: {
        bookingId,
        reporterRole: session.user.roles.includes('driver') ? 'driver' : 'passenger',
        reportedBy: session.user.id,
        kind,
        note,
        lat,
        lng,
        plateNumber,
      },
    });

    // Push live to any connected dispatch consoles.
    publishDispatch({ type: 'safety', eventId: event.id });

    // Audit trail: who raised what, where, with which vehicle linked.
    await db.auditLog
      .create({
        data: {
          actorId: session.user.id,
          actorName: session.user.identifier ?? session.user.id,
          actorRole: session.user.roles[0] ?? 'passenger',
          action: 'safety.sos.raised',
          entityType: 'safety_event',
          entityId: event.id,
          metadata: JSON.stringify({ kind, bookingId, plateNumber, hasCoords: lat !== null && lng !== null }),
        },
      })
      .catch(() => undefined);

    // Dispatch-room alert channel: SMS to ops (simulated when unconfigured)
    const { sendRawSmsToOps } = await import('@/lib/feeder/sms-ops');
    await sendRawSmsToOps(
      `MSAFIRI SOS [${kind.toUpperCase()}] evt ${event.id} booking ${bookingId ?? 'n/a'} ` +
        `plate ${plateNumber ?? 'n/a'} at ${lat?.toFixed(4) ?? '?'},${lng?.toFixed(4) ?? '?'} ` +
        `by ${session.user.identifier}`,
    ).catch(() => undefined);

    return NextResponse.json(
      {
        success: true,
        eventId: event.id,
        message: 'Emergency recorded. The dispatch room has been alerted.',
      },
      { status: 201 },
    );
  } catch (err) {
    console.error('SOS error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

/** GET /api/safety/sos — admin dispatch-room feed (open + recent events). */
export async function GET() {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;

  const events = await loadSafetyFeed();
  return NextResponse.json({ events });
}

/** PATCH /api/safety/sos — admin acknowledges/resolves an event. */
export async function PATCH(req: NextRequest) {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;

  try {
    const body = await req.json();
    const { eventId, status } = body;
    if (typeof eventId !== 'string' || !['acknowledged', 'resolved'].includes(status)) {
      return NextResponse.json({ error: 'eventId and status (acknowledged|resolved) are required' }, { status: 400 });
    }
    const updated = await db.safetyEvent.update({
      where: { id: eventId },
      data: { status },
    });
    // Acknowledge/resolve state changes push to dispatch consoles too.
    publishDispatch({ type: 'safety', eventId: updated.id });
    return NextResponse.json({ success: true, event: updated });
  } catch (err) {
    console.error('SOS patch error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
