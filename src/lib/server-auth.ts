// Server auth guards — the enforcement layer for every API route.
//
// Usage pattern:
//   const auth = await requireSession();
//   if ('res' in auth) return auth.res;
//   const { session } = auth;
//
// Every API route MUST call one of these before touching data or the DB.
// The client-side rbac.ts mirror is for UI only and is never trusted.

import { getServerSession } from 'next-auth';
import { NextResponse } from 'next/server';
import { authOptions, permissionsForRoles } from '@/lib/auth';
import type { Session } from 'next-auth';

export type MsafiriSession = Session & {
  user: Session['user'] & {
    id: string;
    roles: string[];
    permissions: string[];
    driverProfileId: string | null;
  };
};

export type Guard = { session: MsafiriSession } | { res: NextResponse };

function unauthorized(error: string): { res: NextResponse } {
  return { res: NextResponse.json({ error }, { status: 401 }) };
}

function forbidden(error: string): { res: NextResponse } {
  return { res: NextResponse.json({ error }, { status: 403 }) };
}

/** Any authenticated user. */
export async function requireSession(): Promise<Guard> {
  const session = (await getServerSession(authOptions)) as MsafiriSession | null;
  if (!session?.user?.id) return unauthorized('Sign in to continue');
  // Refresh permissions from the server-side map — never trust token claims
  // that predate a role change. Cheap: a map lookup.
  session.user.permissions = permissionsForRoles(session.user.roles);
  return { session };
}

/** Authenticated user holding at least one of the given roles. */
export async function requireRole(...allowed: string[]): Promise<Guard> {
  const auth = await requireSession();
  if ('res' in auth) return auth;
  if (!auth.session.user.roles.some(r => allowed.includes(r))) {
    return forbidden('Your account does not have access to this resource');
  }
  return auth;
}

/** Authenticated user holding at least one of the given permissions. */
export async function requirePermission(...needed: string[]): Promise<Guard> {
  const auth = await requireSession();
  if ('res' in auth) return auth;
  const perms = auth.session.user.permissions;
  if (!needed.some(p => perms.includes(p))) {
    return forbidden('Missing permission for this action');
  }
  return auth;
}

/**
 * Ownership check: the session may touch this booking only if the booking
 * belongs to them (userId or phone match) or they hold an admin permission.
 */
export function canTouchBooking(
  session: MsafiriSession,
  booking: { userId?: string | null; passengerPhone?: string | null },
): boolean {
  const isAdmin = session.user.permissions.includes('admin:read:all');
  if (isAdmin) return true;
  if (booking.userId && booking.userId === session.user.id) return true;
  if (
    booking.passengerPhone &&
    (booking.passengerPhone === session.user.identifier || booking.passengerPhone === session.user.id)
  )
    return true;
  return false;
}

/**
 * Live-position watch authorization: a session may stream a cab's position
 * only if they are the assigned driver, hold a booking on that cab, or are
 * admin. Keeps arbitrary cabs' GPS private.
 */
export async function canWatchTrip(
  session: MsafiriSession,
  cabId: string,
): Promise<boolean> {
  if (session.user.permissions.includes('admin:read:all')) return true;
  if (session.user.driverProfileId === cabId) return true;

  try {
    const { db } = await import('@/lib/db');

    const vehicle = await db.vehicle.findUnique({ where: { id: cabId }, select: { id: true, driverProfileId: true } });
    if (vehicle?.driverProfileId && vehicle.driverProfileId === session.user.driverProfileId) return true;

    const booking = await db.booking.findFirst({
      where: {
        vehicleId: cabId,
        status: { not: 'cancelled' },
        OR: [{ userId: session.user.id }, { passengerPhone: session.user.identifier }],
      },
      select: { id: true },
    });
    return booking !== null;
  } catch {
    // DB-down: fail closed — no position feed without authorization evidence.
    return false;
  }
}
