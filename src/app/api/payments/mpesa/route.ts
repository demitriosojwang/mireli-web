// M-Pesa payments — SERVER-AUTHORITATIVE.
//
// initiate : ownership-checked STK push via the real Daraja module (simulated
//            fallback when credentials are absent, honestly flagged).
// status   : poll by CheckoutRequestID — reflects ONLY webhook-confirmed state.
//            The client can never mark a booking as paid anymore.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession, canTouchBooking } from '@/lib/server-auth';
import { initiateSTKPush } from '@/lib/feeder/daraja';
import { sanitizeInput } from '@/lib/feeder/security';
import { formatKenyanPhone } from '@/lib/feeder/daraja';
import { randomUUID } from 'crypto';

export const dynamic = 'force-dynamic';

async function initiate(req: NextRequest): Promise<NextResponse> {
  // Parse once — the same body dispatches the dev branch or the real flow.
  let body: {
    action?: string;
    checkoutRequestId?: string;
    bookingId?: string;
    phoneNumber?: string;
  } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  // DEV-ONLY branch: simulate the Safaricom callback so the polling flow can
  // complete without real Daraja credentials. Hard-gated by env AND by the
  // transaction actually being flagged simulated — unreachable in production.
  if (body.action === 'dev-simulate-callback') {
    if (process.env.MSAFIRI_ALLOW_SIMULATED_PAYMENTS !== 'true') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const tx = await db.transaction.findFirst({
      where: { checkoutRequestId: body.checkoutRequestId ?? '', isSimulated: true },
      include: { booking: true },
    });
    if (tx && tx.status === 'stk_push_sent') {
      const receiptNo = `SIM${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      await db.transaction.update({
        where: { id: tx.id },
        data: { status: 'confirmed', mpesaReceiptNo: receiptNo, confirmedAt: new Date() },
      });
      await db.booking.update({ where: { id: tx.bookingId }, data: { status: 'confirmed' } });
      await db.auditLog.create({
        data: {
          actorName: 'Dev Simulator',
          actorRole: 'system',
          action: 'payment.dev_simulated',
          entityType: 'transaction',
          entityId: tx.id,
          metadata: JSON.stringify({ bookingId: tx.bookingId, amountKSh: tx.amountKSh }),
        },
      }).catch(() => undefined);
    }
    return NextResponse.json({ success: true });
  }

  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  const session = auth.session;

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId : null;
  const phoneNumber = typeof body.phoneNumber === 'string' ? body.phoneNumber : null;
  if (!bookingId || !phoneNumber) {
    return NextResponse.json({ error: 'bookingId and phoneNumber are required' }, { status: 400 });
  }

  const cleanPhone = formatKenyanPhone(sanitizeInput(phoneNumber));
  if (!/^254\d{9}$/.test(cleanPhone)) {
    return NextResponse.json({ error: 'Enter a valid Kenyan M-Pesa number (07XX… or 2547XX…)' }, { status: 400 });
  }

  const booking = await db.booking.findUnique({ where: { id: bookingId } });
  if (!booking) {
    return NextResponse.json({ error: 'Booking not found' }, { status: 404 });
  }
  if (!canTouchBooking(session, booking)) {
    return NextResponse.json({ error: 'You can only pay for your own bookings' }, { status: 403 });
  }
  if (booking.status === 'cancelled') {
    return NextResponse.json({ error: 'Booking is cancelled' }, { status: 409 });
  }
  if (booking.status === 'confirmed') {
    return NextResponse.json({ error: 'Booking is already paid' }, { status: 409 });
  }

  // Idempotency: reuse a live push instead of double-charging
  const liveTx = await db.transaction.findFirst({
    where: { bookingId, status: 'stk_push_sent' },
    orderBy: { initiatedAt: 'desc' },
  });
  if (liveTx && Date.now() - liveTx.initiatedAt.getTime() < 90_000) {
    return NextResponse.json({
      success: true,
      checkoutRequestId: liveTx.checkoutRequestId,
      status: 'stk_push_sent',
      isSimulated: liveTx.isSimulated,
      message: 'A payment prompt is already on its way to your phone.',
    });
  }

  const amountKSh = booking.farePaid; // server-computed at booking time
  const stk = await initiateSTKPush({
    phoneNumber: cleanPhone,
    amountKSh,
    bookingId: booking.id,
  });

  const tx = await db.transaction.create({
    data: {
      bookingId: booking.id,
      amountKSh,
      status: stk.success ? 'stk_push_sent' : 'failed',
      provider: 'mpesa',
      checkoutRequestId: stk.checkoutRequestId,
      merchantRequestId: stk.merchantRequestId,
      phone: cleanPhone,
      isSimulated: stk.isSimulated,
      idempotencyKey: `idem_${booking.id}_${randomUUID()}`,
      ...(stk.success ? {} : { failedReason: 'STK push failed' }),
    },
  });

  return NextResponse.json({
    success: stk.success,
    checkoutRequestId: stk.checkoutRequestId,
    status: stk.success ? 'stk_push_sent' : 'failed',
    isSimulated: stk.isSimulated,
    amountKSh,
    message: stk.message,
    transactionId: tx.id,
  });
}

async function status(req: NextRequest): Promise<NextResponse> {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  const session = auth.session;

  const checkoutRequestId = req.nextUrl.searchParams.get('checkoutRequestId');
  if (!checkoutRequestId) {
    return NextResponse.json({ error: 'checkoutRequestId is required' }, { status: 400 });
  }

  const tx = await db.transaction.findFirst({
    where: { checkoutRequestId },
    include: { booking: true },
  });
  if (!tx) {
    return NextResponse.json({ error: 'Transaction not found' }, { status: 404 });
  }
  if (!canTouchBooking(session, tx.booking)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return NextResponse.json({
    status: tx.status, // one of: stk_push_sent | confirmed | failed | refunded
    bookingStatus: tx.booking.status,
    mpesaReceiptNo: tx.mpesaReceiptNo,
    amountKSh: tx.amountKSh,
    isSimulated: tx.isSimulated,
  });
}

export async function POST(req: NextRequest) {
  return initiate(req);
}

export async function GET(req: NextRequest) {
  return status(req);
}
