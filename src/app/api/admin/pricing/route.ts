// Admin pricing console API — the single control point for the AppSettings row.
//
// GET  → current settings (as stored) + the fleet-wide baseFare snapshot the
//        fare engine actually charges from.
// PATCH → validated partial update of the AppSettings singleton, with an
//         AuditLog entry capturing the previous values, and — when baseFareStage
//         changes — a fleet-wide sync of Vehicle.baseFare/currentFare so the
//         authoritative fare engine (which charges from vehicle.baseFare) picks
//         the change up immediately. Existing confirmed bookings are untouched.
//
// Guard: requireRole('admin') on every method. Client rbac is UI-only.

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server-auth';

export const dynamic = 'force-dynamic';

/** Validated, bounded ranges for every editable pricing/policy knob. */
const patchSchema = z.object({
  // Fare knobs
  baseFareStage: z.number().int().min(50).max(5000), // KSh per-seat stage base
  offStageSurchargePerKm: z.number().int().min(0).max(500),
  offStageMaxRadiusKm: z.number().int().min(0).max(10),
  charterMultiplier: z.number().min(1).max(3),
  // Nudge (late-fill discount)
  nudgeDiscountPct: z.number().int().min(0).max(80),
  nudgeWindowMin: z.number().int().min(5).max(240),
  // Fill / locking policy
  minFillThreshold: z.number().min(0.1).max(1),
  lockCutoffMin: z.number().int().min(0).max(180),
  // Schedule buffers (minutes)
  securityBufferMin: z.number().int().min(0).max(120),
  ticketingBufferMin: z.number().int().min(0).max(120),
  checkInBufferMin: z.number().int().min(0).max(120),
}).partial();

type PatchInput = z.infer<typeof patchSchema>;

function jsonError(error: string, status = 400) {
  return NextResponse.json({ error }, { status });
}

function settingsRowToJson(row: {
  securityBufferMin: number;
  ticketingBufferMin: number;
  checkInBufferMin: number;
  minFillThreshold: number;
  lockCutoffMin: number;
  nudgeDiscountPct: number;
  nudgeWindowMin: number;
  baseFareStage: number;
  offStageSurchargePerKm: number;
  offStageMaxRadiusKm: number;
  charterMultiplier: number;
}) {
  return {
    securityBufferMin: row.securityBufferMin,
    ticketingBufferMin: row.ticketingBufferMin,
    checkInBufferMin: row.checkInBufferMin,
    minFillThreshold: row.minFillThreshold,
    lockCutoffMin: row.lockCutoffMin,
    nudgeDiscountPct: row.nudgeDiscountPct,
    nudgeWindowMin: row.nudgeWindowMin,
    baseFareStage: row.baseFareStage,
    offStageSurchargePerKm: row.offStageSurchargePerKm,
    offStageMaxRadiusKm: row.offStageMaxRadiusKm,
    charterMultiplier: row.charterMultiplier,
  };
}

/** GET /api/admin/pricing — current AppSettings + fleet baseFare snapshot. */
export async function GET() {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;

  try {
    const row = await db.appSettings.findUnique({ where: { id: 'singleton' } });
    if (!row) return jsonError('AppSettings row not found — run the seed', 404);

    // The fare engine charges from Vehicle.baseFare, so show admins what the
    // fleet is actually charging, and whether it has drifted from the setting.
    const fleet = await db.vehicle.aggregate({
      _min: { baseFare: true },
      _max: { baseFare: true },
      _count: { _all: true },
    });

    return NextResponse.json({
      settings: settingsRowToJson(row),
      fleetBaseFare: {
        vehicles: fleet._count._all,
        min: fleet._min.baseFare,
        max: fleet._max.baseFare,
      },
    });
  } catch (err) {
    console.error('Admin pricing GET error:', err);
    return jsonError('Internal error', 500);
  }
}

/** PATCH /api/admin/pricing — partial update of the AppSettings singleton. */
export async function PATCH(req: NextRequest) {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;
  const session = auth.session;

  try {
    const raw = await req.json().catch(() => null);
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return jsonError(
        first ? `${first.path.join('.') || 'body'}: ${first.message}` : 'Invalid settings payload',
      );
    }
    const patch = parsed.data;
    const keys = Object.keys(patch) as (keyof PatchInput)[];
    if (keys.length === 0) return jsonError('No settings fields provided');

    const result = await db.$transaction(async tx => {
      const current = await tx.appSettings.findUnique({ where: { id: 'singleton' } });
      if (!current) throw new Error('NOT_SEEDED');

      const updated = await tx.appSettings.update({
        where: { id: 'singleton' },
        data: patch,
      });

      // If the stage base changed, sync fleet pricing so the fare engine —
      // which charges from Vehicle.baseFare — reflects the new base at once.
      let fleetSynced = 0;
      if (
        patch.baseFareStage !== undefined &&
        patch.baseFareStage !== current.baseFareStage
      ) {
        const fleet = await tx.vehicle.updateMany({
          data: { baseFare: patch.baseFareStage, currentFare: patch.baseFareStage },
        });
        fleetSynced = fleet.count;
      }

      return { updated, fleetSynced, previous: settingsRowToJson(current) };
    });

    // Audit AFTER commit — never roll back a good update because logging failed.
    await db.auditLog
      .create({
        data: {
          actorId: session.user.id,
          actorName: session.user.name ?? session.user.id,
          actorRole: 'admin',
          action: 'admin.pricing.update',
          entityType: 'appsettings',
          entityId: 'singleton',
          metadata: JSON.stringify({
            previous: result.previous,
            changes: patch,
            fleetBaseFareSynced: result.fleetSynced,
          }),
        },
      })
      .catch(() => undefined);

    return NextResponse.json({
      success: true,
      settings: settingsRowToJson(result.updated),
      fleetBaseFareSynced: result.fleetSynced,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_SEEDED') {
      return jsonError('AppSettings row not found — run the seed', 404);
    }
    console.error('Admin pricing PATCH error:', err);
    return jsonError('Internal error', 500);
  }
}
