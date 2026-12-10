import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession, canWatchTrip } from '@/lib/server-auth';
import { getFix, enrichFix, type RouteContext } from '@/lib/feeder/position-store';
import { TERMINUS_GPS } from '@/lib/feeder/reference';

export const dynamic = 'force-dynamic';

/**
 * POST /api/trips/:id/share — mint (or return) the Share-My-Trip token.
 * Only the booking owner or the assigned driver may mint.
 */
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;

  const { id } = await params;
  const allowed = await canWatchTrip(auth.session, id);
  if (!allowed) {
    return NextResponse.json({ error: 'Not your trip' }, { status: 403 });
  }

  // Find the participant booking (owner) to attach the token to
  const booking = await db.booking.findFirst({
    where: {
      vehicleId: id,
      status: { not: 'cancelled' },
      OR: [{ userId: auth.session.user.id }, { passengerPhone: auth.session.user.identifier }],
    },
    orderBy: { createdAt: 'desc' },
  });

  const token =
    booking?.shareToken ??
    `sh_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

  if (booking && !booking.shareToken) {
    await db.booking.update({ where: { id: booking.id }, data: { shareToken: token } });
  }

  return NextResponse.json({ shareToken: token });
}

/**
 * GET /api/trips/:id/share?token=... — PUBLIC live snapshot for trusted
 * contacts. Read-only, no auth; requires the unguessable token; returns a
 * bounded, PII-minimized payload (first name only, coarse status).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const token = req.nextUrl.searchParams.get('token');
  if (!token) {
    return NextResponse.json({ error: 'token is required' }, { status: 400 });
  }

  const booking = await db.booking.findFirst({
    where: { vehicleId: id, shareToken: token },
    include: {
      vehicle: {
        include: {
          stage: true,
          driverProfile: { include: { user: { select: { name: true } } } },
        },
      },
    },
  });
  if (!booking) {
    return NextResponse.json({ error: 'Invalid share link' }, { status: 404 });
  }

  // Live position from the telemetry store (may be null — driver not moving)
  const vehicle = booking.vehicle;
  let snapshot: Record<string, unknown> = { lat: null, lng: null, status: 'idle' };
  if (vehicle) {
    const ctx: RouteContext = vehicle.direction === 'outbound'
      ? {
          origin: TERMINUS_GPS,
          destination: { lat: vehicle.stage.lat, lng: vehicle.stage.lng },
          travelMin: vehicle.stage.travelMin,
        }
      : {
          origin: { lat: vehicle.stage.lat, lng: vehicle.stage.lng },
          destination: TERMINUS_GPS,
          travelMin: vehicle.stage.travelMin,
        };
    const fix = await getFix(id);
    if (fix) {
      const e = enrichFix(fix, ctx);
      snapshot = {
        lat: fix.lat,
        lng: fix.lng,
        progress: e.routeProgress,
        etaMin: e.etaMin,
        speedKmh: fix.speedKmh,
        status: e.routeProgress >= 0.9 ? 'arriving' : 'en_route',
      };
    }
  }

  return NextResponse.json({
    trip: {
      plateNumber: vehicle?.plateNumber ?? null,
      driverFirstName: (vehicle?.driverProfile?.user?.name ?? 'Driver').split(' ')[0],
      stageName: vehicle?.stage?.name ?? null,
      cabStatus: vehicle?.status ?? null,
      passengerFirstName: booking.passengerName.split(' ')[0],
    },
    live: snapshot,
    // Refresh guidance for the viewer
    pollAfterS: 10,
  });
}
