import { NextRequest, NextResponse } from 'next/server';
import { sendBookingConfirmationSMS, sendDriverDepartureSMS, sendDriverPayoutSMS } from '@/lib/feeder/sms';
import { requireSession } from '@/lib/server-auth';

export async function POST(req: NextRequest) {
  // Authenticated notifications only — prevents the endpoint being used as an
  // open SMS relay. System messages (webhook confirmations, payouts) call the
  // SMS functions directly server-side.
  const auth = await requireSession();
  if ('res' in auth) return auth.res;

  try {
    const body = await req.json();
    const { type = 'booking', ...data } = body;

    let result;
    if (type === 'booking') {
      result = await sendBookingConfirmationSMS({
        phone: data.phone,
        passengerName: data.passengerName,
        trainCode: data.trainCode,
        trainTime: data.trainTime,
        stageName: data.stageName,
        plateNumber: data.plateNumber,
        driverName: data.driverName,
        boardingPin: data.boardingPin,
        receiptNumber: data.receiptNumber,
      });
    } else if (type === 'departure') {
      result = await sendDriverDepartureSMS({
        phone: data.phone,
        passengerName: data.passengerName,
        plateNumber: data.plateNumber,
        stageName: data.stageName,
        etaMin: data.etaMin,
      });
    } else if (type === 'payout') {
      result = await sendDriverPayoutSMS({
        phone: data.phone,
        driverName: data.driverName,
        amountKSh: data.amountKSh,
        txnId: data.txnId,
      });
    } else {
      return NextResponse.json({ error: 'Invalid SMS notification type' }, { status: 400 });
    }

    return NextResponse.json({ success: true, sms: result });
  } catch (err: any) {
    console.error('SMS notification error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
