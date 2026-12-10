// Driver wallet ledger — append-only, reconciles with Daraja B2C.
//
// Invariants:
//   - Balance is derived: SUM(amountKSh) for a driver; never stored separately.
//   - `payout` entries carry the Daraja B2C reference for reconciliation.
//   - Payment confirmation credits the driver; refunds debit what was credited.

import { db } from '@/lib/db';

export type LedgerType = 'earning' | 'payout' | 'refund_debit' | 'refund_credit' | 'bonus';

export async function appendLedgerEntry(entry: {
  driverProfileId: string | null | undefined;
  type: LedgerType;
  amountKSh: number;
  bookingId?: string | null;
  tripReference?: string | null;
  isSimulated?: boolean;
  note?: string;
}): Promise<boolean> {
  if (!entry.driverProfileId) return false; // vehicle has no driver profile yet
  await db.walletEntry.create({
    data: {
      driverProfileId: entry.driverProfileId,
      type: entry.type,
      amountKSh: entry.amountKSh,
      bookingId: entry.bookingId ?? null,
      tripReference: entry.tripReference ?? null,
      isSimulated: entry.isSimulated ?? false,
      note: entry.note ?? null,
    },
  });
  return true;
}

export async function getDriverBalance(driverProfileId: string): Promise<number> {
  const agg = await db.walletEntry.aggregate({
    where: { driverProfileId },
    _sum: { amountKSh: true },
  });
  return agg._sum.amountKSh ?? 0;
}

export async function getDriverStatement(driverProfileId: string, limit = 50) {
  return db.walletEntry.findMany({
    where: { driverProfileId },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

/** Idempotency: has this booking already credited the driver? */
export async function hasEarningEntry(bookingId: string): Promise<boolean> {
  const existing = await db.walletEntry.findFirst({
    where: { bookingId, type: 'earning' },
    select: { id: true },
  });
  return existing !== null;
}

/**
 * Has this driver EVER been credited on the ledger (any booking or backfill)?
 * Used to gate the payout path's pre-ledger backfill: a driver with earning
 * history and a zero balance has already been paid out everything credited —
 * backfilling again would mint money twice.
 */
export async function hasAnyEarningEntry(driverProfileId: string): Promise<boolean> {
  const existing = await db.walletEntry.findFirst({
    where: { driverProfileId, type: 'earning' },
    select: { id: true },
  });
  return existing !== null;
}
