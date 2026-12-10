// Bookings API — SERVER-AUTHORITATIVE.
//
// The client never states the price: `farePaid` in the request body is ignored.
// The fare is computed here from DB state (vehicle + canonical AppSettings)
// using the same pure engine the UI displays, then written in a transaction
// that re-checks seat availability, so two phones racing for the last seat
// cannot both win.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession, type MsafiriSession } from '@/lib/server-auth';
import { computeAuthoritativeFare, getPricingSettings } from '@/lib/server-pricing';
import { sanitizeInput } from '@/lib/feeder/security';
import { formatKenyanPhone } from '@/lib/feeder/daraja';

export const dynamic = 'force-dynamic';

const MAX_SEATS_PER_BOOKING = 14;

type CreateBody = {
  cabId?: unknown;
  passengerName?: unknown;
  passengerPhone?: unknown;
  pickupPoint?: unknown;
  pickupKind?: unknown;
  offStageDistanceKm?: unknown;
  hasTicket?: unknown;
  kind?: unknown;
  seatsRequested?: unknown;
  farePaid?: unknown; // ignored — the server computes the fare
};

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function badRequest(error: string): NextResponse {
  return NextResponse.json({ error }, { status: 400 });
}

async function createBooking(session: MsafiriSession, body: CreateBody): Promise<NextResponse> {
  const kind = body.kind === 'charter' ? 'charter' : 'pooled';
  const pickupKind = body.pickupKind === 'off-stage' ? 'off-stage' : 'stage';

  const seatsRequested =
    kind === 'charter'
      ? null
      : Math.max(1, Math.min(MAX_SEATS_PER_BOOKING, Math.round(num(body.seatsRequested) ?? 1)));

  const cleanName = sanitizeInput(str(body.passengerName) ?? '');
  if (!cleanName || cleanName.length < 2) {
    return badRequest('Valid passenger name is required');
  }

  const rawPhone = str(body.passengerPhone) ?? session.user.id;
  const cleanPhone = formatKenyanPhone(sanitizeInput(rawPhone));

  const cabId = str(body.cabId);
  if (!cabId) return badRequest('cabId is required');

  const settings = await getPricingSettings();
  const offStageDistanceKm =
    pickupKind === 'off-stage'
      ? Math.max(0, Math.min(10, num(body.offStageDistanceKm) ?? 0))
      : null;

  // Phase 1 (outside the tx): existence + friendly early rejections.
  const vehicle = await db.vehicle.findUnique({ where: { id: cabId } });
  if (!vehicle) {
    return NextResponse.json({ error: 'Cab not found' }, { status: 404 });
  }
  if (vehicle.charterLocked) {
    return NextResponse.json({ error: 'Cab is charter-locked' }, { status: 409 });
  }
  if (vehicle.status !== 'filling') {
    return NextResponse.json({ error: `Cab is ${vehicle.status}` }, { status: 409 });
  }
  if (
    pickupKind === 'off-stage' &&
    offStageDistanceKm !== null &&
    offStageDistanceKm > settings.offStageMaxRadiusKm
  ) {
    return NextResponse.json(
      {
        error: `Pickup is beyond the ${settings.offStageMaxRadiusKm} km radius — please meet at the nearest stage.`,
      },
      { status: 422 },
    );
  }

  // Phase 2: authoritative fare (pure computation from DB state).
  const fare = computeAuthoritativeFare({
    vehicle,
    pickupKind,
    offStageDistanceKm,
    kind,
    settings,
  });
  const seatsForBooking = kind === 'charter' ? vehicle.capacity : seatsRequested!;
  // The shared engine prices a pooled booking per seat — multiply by the seats
  // actually reserved (charters already include the whole capacity).
  const fareTotalKSh = kind === 'charter' ? fare.fareTotalKSh : fare.perSeatKSh * seatsForBooking;
  const boardingPin = String(Math.floor(1000 + Math.random() * 9000));

  // Link to a real User row when one exists (FK-safe); phone ownership on the
  // booking still works when the user row is absent (dev).
  const userRow = await db.user
    .findFirst({
      where: { OR: [{ id: session.user.id }, { phone: session.user.id }, { email: session.user.id }] },
      select: { id: true },
    })
    .catch(() => null);

  // Phase 3 (the tx): serialized re-check + commit.
  try {
    const booking = await db.$transaction(
      async (tx) => {
        const fresh = await tx.vehicle.findUnique({ where: { id: cabId } });
        if (!fresh) throw new Error('Cab not found');
        if (fresh.charterLocked) throw new Error('Cab is charter-locked');
        if (fresh.status !== 'filling') throw new Error(`Cab is ${fresh.status}`);
        if (fresh.bookedSeats + seatsForBooking > fresh.capacity) {
          throw new Error('Not enough available seats');
        }

        const created = await tx.booking.create({
          data: {
            vehicleId: cabId,
            stageId: fresh.stageId,
            passengerName: cleanName,
            passengerPhone: cleanPhone,
            pickupPoint: sanitizeInput(str(body.pickupPoint) ?? '') || 'Stage',
            pickupKind,
            offStageDistanceKm,
            hasTicket: body.hasTicket === true,
            direction: fresh.direction,
            kind,
            seatsReserved: seatsForBooking,
            farePaid: fareTotalKSh, // ← server-computed; client value ignored
            boardingPin,
            status: 'awaiting_payment',
            isMine: false,
            userId: userRow?.id ?? null,
          },
        });

        await tx.vehicle.update({
          where: { id: cabId },
          data: {
            bookedSeats: { increment: seatsForBooking },
            ...(kind === 'charter' ? { charterLocked: true } : {}),
          },
        });

        await tx.auditLog.create({
          data: {
            actorId: userRow?.id ?? null, // null keeps the FK optional and safe
            actorName: cleanName,
            actorRole: session.user.roles[0] ?? 'passenger',
            action: 'booking.create',
            entityType: 'booking',
            entityId: created.id,
            metadata: JSON.stringify({
              cabId,
              seats: seatsForBooking,
              fareTotalKSh,
              base: fare.base,
              surcharge: fare.surcharge,
              perSeat: fare.perSeat,
              nudgeApplied: fare.nudgeApplied,
            }),
          },
        });

        return created;
      },
      { timeout: 10_000 }, // SQLite interactive-tx headroom
    );

    return NextResponse.json(
      {
        booking: {
          id: booking.id,
          cabId: booking.vehicleId,
          stageId: booking.stageId,
          passengerName: booking.passengerName,
          passengerPhone: booking.passengerPhone,
          pickupKind: booking.pickupKind,
          offStageDistanceKm: booking.offStageDistanceKm ?? undefined,
          hasTicket: booking.hasTicket,
          direction: booking.direction,
          kind: booking.kind,
          seatsReserved: booking.seatsReserved,
          farePaid: booking.farePaid,
          boardingPin: booking.boardingPin,
          status: booking.status,
          createdAt: booking.createdAt,
          isMine: true,
        },
        fareBreakdown: {
          base: fare.base,
          surcharge: fare.surcharge,
          perSeat: fare.perSeat,
          seats: seatsForBooking,
          subtotal: kind === 'charter' ? fare.subtotal : fare.perSeat * seatsForBooking,
          charterPremium: fare.charterPremium,
          total: fareTotalKSh,
          capped: fare.capped,
          baseApplied: fare.baseAppliedKSh,
          nudgeApplied: fare.nudgeApplied,
        },
      },
      { status: 201 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Booking failed';
    const status =
      msg.includes('Not enough') || msg.includes('charter-locked') || msg.startsWith('Cab is')
        ? 409
        : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

async function listBookings(session: MsafiriSession, url: URL): Promise<NextResponse> {
  const isAdmin = session.user.permissions.includes('admin:read:all');
  const driverProfileId = session.user.driverProfileId;

  const where: Record<string, unknown> = { status: { not: 'cancelled' } };
  const cabId = url.searchParams.get('cabId');
  const mine = url.searchParams.get('mine') === '1';

  if (mine) {
    where.OR = [{ userId: session.user.id }, { passengerPhone: session.user.identifier }];
  } else if (cabId) {
    if (isAdmin) {
      where.vehicleId = cabId;
    } else if (driverProfileId) {
      where.vehicle = { driverProfileId };
    } else {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  } else if (!isAdmin) {
    where.OR = [{ userId: session.user.id }, { passengerPhone: session.user.identifier }];
  }

  try {
    const bookings = await db.booking.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { stage: true, vehicle: true },
    });
    return NextResponse.json({ bookings });
  } catch (err) {
    console.warn('DB bookings query fallback:', err);
    return NextResponse.json({ bookings: [] });
  }
}

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  return listBookings(auth.session, new URL(req.url));
}

export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  try {
    const body = (await req.json()) as CreateBody;
    return await createBooking(auth.session, body);
  } catch (err) {
    console.error('Bookings API error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
