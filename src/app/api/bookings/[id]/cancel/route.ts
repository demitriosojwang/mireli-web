import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession, canTouchBooking } from '@/lib/server-auth';
import { assertTransition } from '@/lib/feeder/state-machine';
import { appendLedgerEntry } from '@/lib/wallet';
import { calculateRevenueSplit } from '@/lib/feeder/daraja';
import { computeCancellationWindow } from '@/lib/feeder/cancellation';
import { randomUUID } from 'crypto';

export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  const session = auth.session;

  const { id } = await params;

  try {
    const booking = await db.booking.findUnique({
      where: { id },
      include: {
        vehicle: { include: { trainSchedule: true, driverProfile: true } },
        transactions: { where: { status: 'confirmed' }, orderBy: { confirmedAt: 'desc' }, take: 1 },
      },
    });

    if (!booking) {
      return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
    }
    if (!canTouchBooking(session, booking)) {
      return NextResponse.json({ error: 'You can only cancel your own bookings' }, { status: 403 });
    }

    // ── Cutoff policy (server-enforced) ──
    const trainTime = booking.vehicle?.trainSchedule?.time; // 'HH:MM'
    if (trainTime) {
      const window = computeCancellationWindow(trainTime);
      if (window.departed) {
        return NextResponse.json({ error: 'This train has already departed' }, { status: 409 });
      }
      if (window.blocked) {
        return NextResponse.json(
          { error: `Free cancellation closed ${Math.round(window.hoursToDeparture * 10) / 10}h before departure — the seat was held for you and the driver is staging.` },
          { status: 409 },
        );
      }
    }

    // ── State machine ──
    if (booking.status === 'completed') {
      return NextResponse.json({ error: 'Completed trips cannot be cancelled' }, { status: 409 });
    }
    assertTransition('booking', booking.status, 'cancelled');

    // ── Refund if a confirmed payment exists (full refund, wallet-aware) ──
    const confirmedTx = booking.transactions[0];
    let refund: { refundId: string; amountKSh: number; ledgerAdjusted: boolean } | null = null;

    if (confirmedTx) {
      const amount = confirmedTx.amountKSh;
      const refundTx = await db.transaction.create({
        data: {
          bookingId: booking.id,
          amountKSh: amount,
          status: 'refunded',
          provider: confirmedTx.provider,
          phone: confirmedTx.phone,
          isSimulated: confirmedTx.isSimulated,
          idempotencyKey: `refund_${booking.id}_${randomUUID()}`,
        },
      });
      // (TODO: real refunds via Daraja B2C refund/Reversal API — recorded here, executed via ops.)
      // Wallet: debit the driver's prior earning (platform bears the refund).
      const driverProfileId = booking.vehicle?.driverProfileId ?? null;
      if (driverProfileId) {
        const split = calculateRevenueSplit(amount, { hasSacco: !!booking.vehicle?.saccoId });
        await appendLedgerEntry({
          driverProfileId,
          type: 'refund_debit',
          amountKSh: -split.driverPayoutKSh,
          bookingId: booking.id,
          note: `Refund after cancellation ${refundTx.id}`,
        });
        refund = { refundId: refundTx.id, amountKSh: amount, ledgerAdjusted: true };
      } else {
        refund = { refundId: refundTx.id, amountKSh: amount, ledgerAdjusted: false };
      }
    }

    // ── Release seats + cancel booking atomically ──
    await db.$transaction(
      async (tx) => {
        await tx.booking.update({
          where: { id },
          data: { status: 'cancelled' },
        });

        if (booking.vehicleId) {
          const wasCharter = booking.kind === 'charter';
          await tx.vehicle.updateMany({
            where: { id: booking.vehicleId, bookedSeats: { gte: booking.seatsReserved } },
            data: {
              bookedSeats: { decrement: booking.seatsReserved },
              ...(wasCharter ? { charterLocked: false } : {}),
            },
          });
        }

        await tx.auditLog.create({
          data: {
            actorId: session.user.id,
            actorName: booking.passengerName,
            actorRole: session.user.roles[0] ?? 'passenger',
            action: 'booking.cancel',
            entityType: 'booking',
            entityId: booking.id,
            metadata: JSON.stringify({
              seatsReleased: booking.seatsReserved,
              kind: booking.kind,
              refunded: refund?.amountKSh ?? 0,
            }),
          },
        });
      },
      { timeout: 10_000 },
    );

    return NextResponse.json({
      success: true,
      message: 'Booking cancelled' + (refund ? ` · KSh ${refund.amountKSh} refund initiated` : ''),
      refund,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error';
    const status = message.startsWith('Illegal') ? 409 : 500;
    console.error('Cancel booking error:', err);
    return NextResponse.json({ error: message }, { status: status === 409 ? 409 : 500 });
  }
}
