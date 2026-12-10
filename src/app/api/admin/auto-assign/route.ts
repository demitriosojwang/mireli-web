import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server-auth';

export async function POST(req: NextRequest) {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;
  const session = auth.session;

  try {
    const { trainId } = await req.json();

    if (!trainId) {
      return NextResponse.json({ error: 'trainId is required' }, { status: 400 });
    }

    const train = await db.trainSchedule.findUnique({ where: { id: trainId } });
    if (!train) {
      return NextResponse.json({ error: 'Train not found' }, { status: 404 });
    }

    // 1. Fetch unassigned bookings (large groups first — bin packing)
    const unassignedBookings: any[] = await db.booking.findMany({
      where: {
        vehicleId: null,
        direction: train.direction,
        status: { not: 'cancelled' },
      },
      orderBy: { seatsReserved: 'desc' },
    });

    // 2. Fetch available vehicles for this train — COMPLIANCE ENFORCED:
    // only drivers fully verified (all documents approved) may be dispatched.
    const availableVehicles: any[] = await db.vehicle.findMany({
      where: {
        trainScheduleId: trainId,
        status: 'filling',
        charterLocked: false,
        driverProfile: {
          isVerified: true,
          complianceStatus: 'verified',
        },
      },
      include: {
        driverProfile: { include: { user: true } },
      },
    });

    // Fairness-aware ordering (documented in the admin UI): emptier cabs get
    // filled first (load balancing), with a small edge for top-rated drivers.
    availableVehicles.sort((a, b) => {
      const fillA = a.capacity > 0 ? a.bookedSeats / a.capacity : 1;
      const fillB = b.capacity > 0 ? b.bookedSeats / b.capacity : 1;
      if (fillA !== fillB) return fillA - fillB;
      return (b.driverProfile?.rating ?? 0) - (a.driverProfile?.rating ?? 0);
    });

    const assignments: Array<{ bookingId: string; vehicleId: string; seats: number }> = [];
    const details: string[] = [];

    for (const booking of unassignedBookings) {
      const candidate = availableVehicles.find(
        v => v.capacity - v.bookedSeats >= booking.seatsReserved,
      );
      if (!candidate) {
        details.push(`${booking.passengerName}: no compliant vehicle with ${booking.seatsReserved} seats`);
        continue;
      }

      assignments.push({ bookingId: booking.id, vehicleId: candidate.id, seats: booking.seatsReserved });
      details.push(`${booking.passengerName} → ${candidate.plateNumber} (${candidate.driverProfile?.user?.name ?? 'driver'})`);

      candidate.bookedSeats += booking.seatsReserved;
    }

    // 3. Commit assignments in one transaction
    await db.$transaction(async tx => {
      for (const a of assignments) {
        await tx.booking.update({
          where: { id: a.bookingId },
          data: { vehicleId: a.vehicleId },
        });
      }
      for (const vehicleId of new Set(assignments.map(a => a.vehicleId))) {
        const seats = assignments
          .filter(a => a.vehicleId === vehicleId)
          .reduce((s, a) => s + a.seats, 0);
        await tx.vehicle.update({
          where: { id: vehicleId },
          data: { bookedSeats: { increment: seats } },
        });
      }
    });

    await db.auditLog
      .create({
        data: {
          actorId: session.user.id,
          actorName: session.user.name ?? session.user.id,
          actorRole: 'admin',
          action: 'admin.autoassign',
          entityType: 'train',
          entityId: trainId,
          metadata: JSON.stringify({ assigned: assignments.length, unassigned: unassignedBookings.length - assignments.length }),
        },
      })
      .catch(() => undefined);

    return NextResponse.json({
      assigned: assignments.length,
      unassigned: unassignedBookings.length - assignments.length,
      details,
    });
  } catch (err) {
    console.error('Auto-assign error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
