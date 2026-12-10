import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { disburseB2CDriverPayout, calculateRevenueSplit } from '@/lib/feeder/daraja';
import { sendDriverPayoutSMS } from '@/lib/feeder/sms';
import { requireRole } from '@/lib/server-auth';
import {
  appendLedgerEntry,
  getDriverBalance,
  hasAnyEarningEntry,
  hasEarningEntry,
} from '@/lib/wallet';

const MIN_PAYOUT_KSH = 50;

export async function POST(req: NextRequest) {
  // Driver-only action: a driver cashes out THEIR trip. Admins may trigger on
  // behalf of a vehicle. `tripEarningsKSh` from the body is NEVER trusted —
  // the gross is derived from confirmed bookings on the vehicle (or the
  // session driver's own vehicle).
  const auth = await requireRole('driver', 'admin');
  if ('res' in auth) return auth.res;
  const session = auth.session;

  try {
    const body = await req.json().catch(() => ({}));
    const vehicleId = typeof body?.vehicleId === 'string' ? body.vehicleId : null;

    if (!vehicleId && !session.user.driverProfileId) {
      return NextResponse.json({ error: 'vehicleId is required' }, { status: 400 });
    }

    // Resolve the target vehicle with ownership: non-admin drivers may only
    // cash out vehicles assigned to their own driver profile.
    const isAdmin = session.user.permissions.includes('admin:read:all');
    const where = isAdmin
      ? vehicleId
        ? { id: vehicleId }
        : { driverProfileId: session.user.driverProfileId ?? '__none__' }
      : { driverProfileId: session.user.driverProfileId ?? '__none__', ...(vehicleId ? { id: vehicleId } : {}) };

    let vehicle: Prisma.VehicleGetPayload<{
      include: { driverProfile: { include: { user: true } }; bookings: true };
    }> | null = null;
    let driverPhone: string | null = null;
    let driverName = 'Driver';
    let totalGross = 0;

    try {
      vehicle = await db.vehicle.findFirst({
        where,
        include: {
          driverProfile: { include: { user: true } },
          bookings: { where: { status: 'confirmed' } },
        },
      });

      if (vehicle) {
        if (vehicle.driverProfile?.user) {
          driverName = vehicle.driverProfile.user.name;
          driverPhone = vehicle.driverProfile.user.phone;
        }
        // Gross derived from DB bookings only — never from the request body.
        totalGross = vehicle.bookings.reduce((sum, b) => sum + b.farePaid, 0);
      }
    } catch (err) {
      console.error('DB vehicle lookup for payout failed:', err);
    }

    if (totalGross <= 0) {
      return NextResponse.json(
        { error: 'No confirmed bookings to pay out for this vehicle' },
        { status: 409 },
      );
    }
    if (!driverPhone) {
      return NextResponse.json({ error: 'Driver phone not on file — cannot disburse' }, { status: 409 });
    }

    // Ledger-gated: the wallet balance (earnings minus payouts) is the ceiling.
    // Pre-ledger backfill applies only to a driver with NO earning history at
    // all: legacy rows may credit without a bookingId, so per-booking checks
    // cannot see them. A driver with earning history and a zero balance has
    // already been paid out everything credited — backfilling again would
    // mint money twice.
    const driverProfileId = vehicle?.driverProfileId ?? session.user.driverProfileId;
    let balance = driverProfileId ? await getDriverBalance(driverProfileId) : 0;
    if (
      balance === 0 &&
      driverProfileId &&
      vehicle &&
      !(await hasAnyEarningEntry(driverProfileId))
    ) {
      for (const b of vehicle.bookings) {
        if (b.farePaid <= 0) continue;
        if (await hasEarningEntry(b.id)) continue; // webhook already credited
        const bookingSplit = calculateRevenueSplit(b.farePaid, { hasSacco: !!vehicle.saccoId });
        await appendLedgerEntry({
          driverProfileId,
          type: 'earning',
          amountKSh: bookingSplit.driverPayoutKSh,
          bookingId: b.id,
          note: 'Pre-ledger confirmed booking credit (reconciliation backfill)',
        });
        balance += bookingSplit.driverPayoutKSh;
      }
    }

    const split = calculateRevenueSplit(totalGross, { hasSacco: !!vehicle?.saccoId });
    let payoutAmount = split.driverPayoutKSh;
    if (payoutAmount > balance) {
      payoutAmount = Math.max(0, balance); // never pay more than earned minus paid
    }
    if (payoutAmount < MIN_PAYOUT_KSH) {
      return NextResponse.json(
        { error: `Wallet balance too low for payout (available KSh ${balance})` },
        { status: 409 },
      );
    }

    // Trigger Daraja B2C disbursement
    const payoutResult = await disburseB2CDriverPayout({
      driverPhone,
      amountKSh: payoutAmount,
      driverName,
      tripId: `trip_${Date.now()}`,
    });

    // Debit the wallet immediately with the B2C reference for reconciliation
    if (driverProfileId) {
      await appendLedgerEntry({
        driverProfileId,
        type: 'payout',
        amountKSh: -payoutAmount,
        tripReference: payoutResult.transactionId,
        isSimulated: payoutResult.isSimulated,
        note: `B2C disbursement to ${driverPhone}`,
      });
    }

    // Dispatch Africa's Talking driver payout SMS
    await sendDriverPayoutSMS({
      phone: driverPhone,
      driverName,
      amountKSh: payoutAmount,
      txnId: payoutResult.transactionId,
    });

    try {
      await db.auditLog.create({
        data: {
          actorName: 'Daraja B2C Disbursement',
          actorRole: 'system',
          action: 'driver.payout.b2c',
          entityType: 'payout',
          entityId: payoutResult.transactionId,
          metadata: JSON.stringify({
            driverName,
            driverPhone,
            totalGrossKSh: totalGross,
            platformFeeKSh: split.platformFeeKSh,
            driverPayoutKSh: payoutAmount,
            saccoCutKSh: split.saccoCutKSh,
            isSimulated: payoutResult.isSimulated,
          }),
        },
      });
    } catch {
      // Ignored if DB table not available
    }

    return NextResponse.json({
      success: true,
      payout: {
        driverName,
        driverPhone,
        grossEarningsKSh: totalGross,
        platformFeeKSh: split.platformFeeKSh,
        saccoCutKSh: split.saccoCutKSh,
        driverPayoutKSh: payoutAmount,
        walletBalanceBeforeKSh: balance,
        transactionId: payoutResult.transactionId,
        message: payoutResult.message,
        isSimulated: payoutResult.isSimulated,
      },
    });
  } catch (err) {
    console.error('B2C Payout error:', err);
    const message = err instanceof Error ? err.message : 'Internal error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
