// Cron: poll Kenya Railways train status → update TrainSchedule → alert.
//
// Schedule via any external cron (Vercel Cron, GitHub Actions, k8s CronJob):
//   */5 * * * *  → GET /api/cron/train-status
//
// Auth: MSAFIRI_CRON_SECRET (Authorization: Bearer <secret>). Vercel Cron
// sends exactly this header when the env var is set on the deployment.
// Behavior is defined by three source modes (see train-status.ts):
//   live — poll the configured feed, apply real diffs
//   sim  — dev simulation, flagged in results and audits
//   off  — no-op with an explicit report (200, source: 'off')
//
// Delivery guarantees:
//   - SMS is deduped per (train, newDelay) via a TrainAlert row — repeated
//     polls with the same delay never re-text drivers or passengers.
//   - A delay drop to 0 (back on time) updates the schedule but texts no one.
//   - Cancellations update status; alerting for cancellations is intentionally
//     NOT automated (call-center territory) and is left to the ops channel.

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import {
  getStatusMode,
  fetchLiveStatuses,
  buildSimulatedStatuses,
  type TrainStatusReport,
} from '@/lib/feeder/train-status';
import { sendTrainDelaySmsToPassenger, sendTrainDelaySmsToDriver } from '@/lib/feeder/sms';
import { atTime } from '@/lib/feeder/reference';
import type { SMSResult } from '@/lib/feeder/sms';
import { publishDispatch } from '@/lib/feeder/dispatch-bus';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type AlertOutcome = {
  trainId: string;
  code: string;
  time: string;
  previousDelay: number;
  newDelay: number;
  passengersTexted: number;
  driversTexted: number;
  smsSimulated: boolean;
};

function authorize(req: NextRequest): boolean {
  const secret = process.env.MSAFIRI_CRON_SECRET;
  if (!secret) return false; // unset secret = endpoint disabled
  const header = req.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  return token.length > 0 && token === secret;
}

export async function GET(req: NextRequest) {
  if (!authorize(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const mode = getStatusMode();

  try {
    if (mode === 'off') {
      return NextResponse.json({
        ok: true,
        source: 'off',
        message: 'No train status source configured (set MSAFIRI_TRAIN_STATUS_MODE and MSAFIRI_KRC_STATUS_URL).',
        updated: [],
      });
    }

    // Load the schedule once — both the live and sim paths normalize against it.
    const trains = await db.trainSchedule.findMany({
      select: { id: true, code: true, time: true, direction: true, delayMinutes: true, status: true },
    });

    let reports: TrainStatusReport[];
    if (mode === 'live') {
      reports = await fetchLiveStatuses(process.env.MSAFIRI_KRC_STATUS_URL as string);
    } else {
      reports = buildSimulatedStatuses(
        trains.map(t => ({ code: t.code, time: t.time, direction: t.direction })),
      );
    }

    // The alert window: services still ahead of the clock today. Past
    // departures do not need delay texts, and matching on the absolute
    // departure timestamp keeps code+time pairs unambiguous.
    const now = Date.now();
    const windowEndMs = now + 12 * 60 * 60 * 1000;

    const updated: AlertOutcome[] = [];

    for (const report of reports) {
      const train = trains.find(
        t => t.code.toLowerCase() === report.code.toLowerCase() && t.time === report.time,
      );
      if (!train) continue; // feed mentioned a service we don't run — ignore

      const departureMs = atTime(train.time);
      const inWindow = departureMs >= now && departureMs <= windowEndMs;

      const newDelay = report.delayMinutes ?? train.delayMinutes;
      const newStatus = report.status ?? (newDelay > 0 ? 'delayed' : train.status);
      const delayChanged = newDelay !== train.delayMinutes;

      if (!delayChanged && newStatus === train.status) continue;

      const previousDelay = train.delayMinutes;

      await db.trainSchedule.update({
        where: { id: train.id },
        data: { delayMinutes: newDelay, status: newStatus },
      });

      await db.auditLog
        .create({
          data: {
            actorName: 'KRC Status Poller',
            actorRole: 'system',
            action: 'train.status.poll',
            entityType: 'train',
            entityId: train.id,
            metadata: JSON.stringify({
              source: report.sourceDetail,
              mode,
              previous: { delayMinutes: previousDelay, status: train.status },
              next: { delayMinutes: newDelay, status: newStatus },
            }),
          },
        })
        .catch(() => undefined);

      // Push live to any connected dispatch consoles.
      publishDispatch({ type: 'trains', trainId: train.id });

      // Alert only for a worsening/upcoming delay, only inside the window,
      // and only once per (train, delay) pair.
      const shouldAlert =
        inWindow && newDelay > 0 && newDelay > previousDelay;
      let passengersTexted = 0;
      let driversTexted = 0;
      let smsSimulated = false;

      if (shouldAlert) {
        const already = await db.trainAlert.findUnique({
          where: { trainId_delayMinutes: { trainId: train.id, delayMinutes: newDelay } },
          select: { id: true },
        });

        if (!already) {
          await db.trainAlert.create({
            data: {
              trainId: train.id,
              delayMinutes: newDelay,
              source: report.sourceDetail,
            },
          });

          const [affectedBookings, affectedVehicles] = await Promise.all([
            db.booking.findMany({
              where: {
                vehicle: { trainScheduleId: train.id },
                status: { in: ['reserved', 'awaiting_payment', 'payment_confirmed', 'confirmed'] },
              },
              select: {
                passengerName: true,
                passengerPhone: true,
                user: { select: { phone: true } },
                stage: { select: { name: true } },
              },
              distinct: ['passengerPhone'],
            }),
            db.vehicle.findMany({
              where: { trainScheduleId: train.id, driverProfileId: { not: null } },
              select: { driverProfile: { select: { user: { select: { phone: true, name: true } } } } },
              distinct: ['driverProfileId'],
            }),
          ]);

          const passengerPhones = new Set<string>();
          for (const b of affectedBookings) {
            const phone = b.user?.phone ?? b.passengerPhone;
            if (phone) passengerPhones.add(phone);
          }
          const driverPhones = new Map<string, string>();
          for (const v of affectedVehicles) {
            const u = v.driverProfile?.user;
            if (u?.phone) driverPhones.set(u.phone, u.name ?? 'Driver');
          }

          const passengerResults: SMSResult[] = [];
          for (const phone of passengerPhones) {
            passengerResults.push(
              await sendTrainDelaySmsToPassenger({
                phone,
                passengerName: 'Customer',
                trainCode: train.code,
                trainTime: train.time,
                delayMinutes: newDelay,
                stageName: 'your stage',
              }),
            );
          }
          const driverResults: SMSResult[] = [];
          for (const [phone, name] of driverPhones) {
            driverResults.push(
              await sendTrainDelaySmsToDriver({
                phone,
                driverName: name,
                trainCode: train.code,
                trainTime: train.time,
                delayMinutes: newDelay,
              }),
            );
          }

          passengersTexted = passengerResults.length;
          driversTexted = driverResults.length;
          smsSimulated =
            passengerResults.some(r => r.isSimulated) || driverResults.some(r => r.isSimulated);
        }
      }

      updated.push({
        trainId: train.id,
        code: train.code,
        time: train.time,
        previousDelay,
        newDelay,
        passengersTexted,
        driversTexted,
        smsSimulated,
      });
    }

    return NextResponse.json({ ok: true, source: mode, polled: reports.length, updated });
  } catch (err) {
    console.error('Train status poll failed:', err);
    const message = err instanceof Error ? err.message : 'Poll failed';

    await db.auditLog
      .create({
        data: {
          actorName: 'KRC Status Poller',
          actorRole: 'system',
          action: 'train.status.poll.error',
          entityType: 'train',
          entityId: null,
          metadata: JSON.stringify({ mode, error: message }),
        },
      })
      .catch(() => undefined);

    return NextResponse.json({ error: message }, { status: 502 });
  }
}
