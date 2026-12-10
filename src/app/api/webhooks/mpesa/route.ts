import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { calculateRevenueSplit } from '@/lib/feeder/daraja';
import { sendBookingConfirmationSMS } from '@/lib/feeder/sms';
import { assertTransition } from '@/lib/feeder/state-machine';
import { appendLedgerEntry, hasEarningEntry } from '@/lib/wallet';

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json();

    const callback = rawBody?.Body?.stkCallback;
    if (!callback) {
      return NextResponse.json({ error: 'Invalid Safaricom payload format' }, { status: 400 });
    }

    const {
      MerchantRequestID,
      CheckoutRequestID,
      ResultCode,
      ResultDesc,
      CallbackMetadata,
    } = callback;

    const isSuccess = ResultCode === 0;

    let mpesaReceiptNo: string | null = null;
    let paidAmount: number | null = null;
    let phoneNumber = '';

    if (CallbackMetadata?.Item) {
      for (const item of CallbackMetadata.Item) {
        if (item.Name === 'MpesaReceiptNumber') mpesaReceiptNo = String(item.Value);
        if (item.Name === 'Amount') paidAmount = Number(item.Value);
        if (item.Name === 'PhoneNumber') phoneNumber = String(item.Value);
      }
    }

    try {
      // Find matching transaction — the callback must name a push WE initiated
      // and that is still pending. This is the replay/stale-callback guard.
      const tx = await db.transaction.findFirst({
        where: { checkoutRequestId: CheckoutRequestID },
        include: {
          booking: {
            include: {
              stage: true,
              vehicle: {
                include: {
                  trainSchedule: true,
                  driverProfile: { include: { user: true } },
                },
              },
            },
          },
        },
      });

      if (tx && tx.status !== 'stk_push_sent') {
        // Already confirmed/failed/refunded — ack but do not re-process
        return NextResponse.json({ ResultCode: 0, ResultDesc: 'Duplicate callback ignored' });
      }

      if (tx && isSuccess && (paidAmount === null || Math.abs(paidAmount - tx.amountKSh) > 1)) {
        // Amount mismatch: never confirm a booking against a wrong payment.
        // State-machine-checked: only a pending push may land on 'failed'.
        assertTransition('transaction', tx.status, 'failed');
        await db.transaction.update({
          where: { id: tx.id },
          data: {
            status: 'failed',
            failedReason: `Amount mismatch: expected KSh ${tx.amountKSh}, callback reported KSh ${paidAmount ?? 'unknown'}`,
          },
        });
        await db.auditLog
          .create({
            data: {
              actorName: 'Safaricom Daraja IPN',
              actorRole: 'gateway',
              action: 'payment.webhook.amount_mismatch',
              entityType: 'transaction',
              entityId: tx.id,
              metadata: JSON.stringify({ expected: tx.amountKSh, reported: paidAmount }),
            },
          })
          .catch(() => undefined);
        return NextResponse.json({ ResultCode: 0, ResultDesc: 'Amount mismatch recorded' });
      }

      if (tx) {
        // A success callback without metadata/receipt is not confirmable
        if (isSuccess && !mpesaReceiptNo) {
          await db.transaction.update({
            where: { id: tx.id },
            data: { status: 'failed', failedReason: 'Success callback missing receipt metadata' },
          });
          return NextResponse.json({ ResultCode: 0, ResultDesc: 'Missing metadata recorded' });
        }
        const receiptForRecord = mpesaReceiptNo ?? 'UNKNOWN';
        const amountForSplit = paidAmount ?? tx.amountKSh;
        if (isSuccess) {
          // Revenue split — single authority, Sacco-aware
          const split = calculateRevenueSplit(amountForSplit, {
            hasSacco: !!tx.booking?.vehicle?.saccoId,
          });

          // State-machine-checked transitions
          assertTransition('transaction', tx.status, 'confirmed');
          assertTransition('booking', tx.booking.status, 'confirmed');

          // Update transaction
          await db.transaction.update({
            where: { id: tx.id },
            data: {
              status: 'confirmed',
              mpesaReceiptNo: receiptForRecord,
              feePlatform: split.platformFeeKSh,
              feeDriver: split.driverPayoutKSh,
              feeSacco: split.saccoCutKSh,
              confirmedAt: new Date(),
            },
          });

          // Update booking to confirmed
          await db.booking.update({
            where: { id: tx.bookingId },
            data: { status: 'confirmed' },
          });

          // Credit the driver's wallet ledger (idempotent, append-only)
          const driverProfileId = tx.booking?.vehicle?.driverProfileId;
          if (driverProfileId && !(await hasEarningEntry(tx.bookingId))) {
            await appendLedgerEntry({
              driverProfileId,
              type: 'earning',
              amountKSh: split.driverPayoutKSh,
              bookingId: tx.bookingId,
              note: `Fare ${receiptForRecord} · platform ${split.platformFeeKSh} · sacco ${split.saccoCutKSh}`,
            });
          }

          // Dispatch Africa's Talking confirmation SMS with 4-digit Boarding PIN
          const booking = tx.booking;
          if (booking && (phoneNumber || booking.passengerPhone)) {
            const recipientPhone = phoneNumber || booking.passengerPhone || '';
            const train = booking.vehicle?.trainSchedule;
            const driverUser = booking.vehicle?.driverProfile?.user;

            await sendBookingConfirmationSMS({
              phone: recipientPhone,
              passengerName: booking.passengerName,
              trainCode: train?.code || 'Madaraka Express',
              trainTime: train?.time || '15:00',
              stageName: booking.stage?.name || 'Stage',
              plateNumber: booking.vehicle?.plateNumber,
              driverName: driverUser?.name || 'Driver',
              boardingPin: booking.boardingPin,
              receiptNumber: receiptForRecord,
            });
          }

          // Audit log entry
          await db.auditLog.create({
            data: {
              actorName: 'Safaricom Daraja IPN',
              actorRole: 'gateway',
              action: 'payment.webhook.confirmed',
              entityType: 'transaction',
              entityId: tx.id,
              metadata: JSON.stringify({
                checkoutRequestId: CheckoutRequestID,
                mpesaReceiptNo: receiptForRecord,
                amount: amountForSplit,
                platformFee: split.platformFeeKSh,
                driverPayout: split.driverPayoutKSh,
              }),
            },
          });
        } else {
          // Failed payment — state-machine-checked
          assertTransition('transaction', tx.status, 'failed');
          assertTransition('booking', tx.booking.status, 'payment_failed');
          await db.transaction.update({
            where: { id: tx.id },
            data: {
              status: 'failed',
              failedReason: ResultDesc || 'Payment declined by user or timed out',
            },
          });

          await db.booking.update({
            where: { id: tx.bookingId },
            data: { status: 'payment_failed' },
          });
        }
      }
    } catch (dbErr) {
      console.warn('DB update in Safaricom webhook failed:', dbErr);
    }

    // Safaricom requires a 200 OK with ResultCode 0 response acknowledgement
    return NextResponse.json({
      ResultCode: 0,
      ResultDesc: 'Callback processed successfully',
    });
  } catch (err: any) {
    console.error('Daraja Webhook error:', err);
    return NextResponse.json({ ResultCode: 1, ResultDesc: err.message }, { status: 500 });
  }
}
