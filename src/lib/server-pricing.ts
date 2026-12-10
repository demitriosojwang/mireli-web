// Server-owned pricing authority.
//
// Clients may REQUEST a booking; only this module + the DB decide what it costs.
// Client-displayed fares (calc.ts) use the same pure engine, so they agree with
// the server in the normal case — but the server's number is the one charged.
//
// The DB `AppSettings` row (edited via the admin pricing console) is the
// canonical store. DEFAULT_SETTINGS is used only until the seeder has run —
// there is no per-environment or seed-fleet fallback.

import { computeFare, computeTripTiming } from '@/lib/feeder/calc';
import { DEFAULT_SETTINGS } from '@/lib/feeder/reference';
import { STAGES, TRAINS } from '@/lib/feeder/reference';
import type { FareBreakdown, Settings, CabType, CabStatus, Direction } from '@/lib/feeder/types';
import type { Vehicle } from '@prisma/client';

export type PricingSettings = Settings;

/** Load canonical pricing settings from the DB. */
export async function getPricingSettings(): Promise<PricingSettings> {
  const { db } = await import('@/lib/db');
  const row = await db.appSettings.findFirst();
  if (!row) return DEFAULT_SETTINGS; // pre-seed dev only — seeder creates the row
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

function asCab(v: Vehicle): Parameters<typeof computeTripTiming>[0] {
  return {
    id: v.id,
    driverName: 'server',
    driverRating: 4.8,
    plateNumber: v.plateNumber,
    cabType: v.cabType as CabType,
    capacity: v.capacity,
    stageId: v.stageId,
    trainId: v.trainScheduleId,
    direction: (v.direction as Direction) ?? 'inbound',
    bookedSeats: v.bookedSeats,
    status: (v.status as CabStatus) ?? 'filling',
    baseFare: v.baseFare,
    currentFare: v.currentFare,
    charterLocked: v.charterLocked,
  };
}

/** Nudge (late-fill discount) eligibility — decided from DB vehicle state. */
function nudgeEligible(v: Vehicle, settings: PricingSettings, now: number): boolean {
  const stage = STAGES.find(s => s.id === v.stageId);
  const train = TRAINS.find(t => t.id === v.trainScheduleId);
  if (!stage || !train) return false;
  const timing = computeTripTiming(asCab(v), stage, train, settings, false, now);
  return timing.shouldNudge && !v.charterLocked;
}

export type AuthoritativeFare = FareBreakdown & {
  /** THE number the passenger is charged. */
  fareTotalKSh: number;
  perSeatKSh: number;
  baseAppliedKSh: number;
  nudgeApplied: boolean;
};

/**
 * Compute the authoritative fare for a booking request.
 *
 * Reuses the shared computeFare engine with a server-decided base seat price:
 * nudged (late-fill discount) when the DB state says so, otherwise baseFare.
 * Distance surcharge + charter premium come from the same engine, so the
 * server's number is always derivable and auditable.
 */
export function computeAuthoritativeFare(params: {
  vehicle: Vehicle;
  pickupKind: 'stage' | 'off-stage';
  offStageDistanceKm?: number | null;
  kind: 'pooled' | 'charter';
  now?: number;
  settings: PricingSettings;
}): AuthoritativeFare {
  const { vehicle, pickupKind, offStageDistanceKm, kind, now = Date.now(), settings } = params;

  const nudgeApplied = kind === 'pooled' && nudgeEligible(vehicle, settings, now);
  const baseAppliedKSh = nudgeApplied
    ? Math.round(vehicle.baseFare * (1 - settings.nudgeDiscountPct / 100))
    : vehicle.baseFare;

  const breakdown = computeFare({
    settings: { ...settings, baseFareStage: baseAppliedKSh },
    pickupKind,
    offStageDistanceKm: offStageDistanceKm ?? undefined,
    kind,
    capacity: vehicle.capacity,
  });

  return {
    ...breakdown,
    fareTotalKSh: breakdown.total,
    perSeatKSh: breakdown.perSeat,
    baseAppliedKSh,
    nudgeApplied,
  };
}
