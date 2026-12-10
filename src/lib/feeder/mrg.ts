// Driver Minimum Revenue Guarantee (MRG) & Streak Incentives Engine
// Borrows playbooks from Uber / Bolt to underwrite driver supply during off-peak
// or high-friction train timings (e.g., 08:00 AM early morning departures).

import type { Cab, Train, Booking } from './types';

export type StreakTier = {
  tripsRequired: number;
  bonusKSh: number;
  badge: string;
};

export const STREAK_TIERS: StreakTier[] = [
  { tripsRequired: 3, bonusKSh: 450, badge: 'Bronze Hustler' },
  { tripsRequired: 5, bonusKSh: 850, badge: 'Silver Captain' },
  { tripsRequired: 8, bonusKSh: 1600, badge: 'Gold Fleet Star' },
];

export type MRGResult = {
  qualifiesForMRG: boolean;
  actualGrossKSh: number;
  guaranteedFloorKSh: number;
  subsidyKSh: number; // Top-up funded by Msafiri platform to underwrite early morning supply
  explanation: string;
};

// 1. Compute Driver Streak Incentive Bonus
export function computeDriverStreakBonus(completedTrips: number): {
  currentTier: StreakTier | null;
  nextTier: StreakTier | null;
  tripsToNext: number;
  totalBonusKSh: number;
} {
  let earnedBonus = 0;
  let currentTier: StreakTier | null = null;
  let nextTier: StreakTier | null = STREAK_TIERS[0];

  for (const tier of STREAK_TIERS) {
    if (completedTrips >= tier.tripsRequired) {
      earnedBonus = tier.bonusKSh;
      currentTier = tier;
    }
  }

  const upcoming = STREAK_TIERS.find(t => t.tripsRequired > completedTrips);
  nextTier = upcoming || null;
  const tripsToNext = upcoming ? upcoming.tripsRequired - completedTrips : 0;

  return {
    currentTier,
    nextTier,
    tripsToNext,
    totalBonusKSh: earnedBonus,
  };
}

// 2. Minimum Revenue Guarantee (MRG) Supply Underwriting
// For 08:00 AM morning departures or 22:00 PM night departures, if a driver
// commits their vehicle on-stage before cutoff, Msafiri guarantees a minimum payout.
export function calculateMRGSubsidy(
  cab: Cab,
  train: Train,
  cabBookings: Booking[],
): MRGResult {
  const isHighStakesTrain = train.time === '08:00' || train.time === '22:00';
  const actualGrossKSh = cabBookings
    .filter(b => b.status !== 'cancelled')
    .reduce((sum, b) => sum + b.farePaid, 0);

  // Guaranteed floors based on vehicle capacity
  // 4-seater: KSh 1,350 floor (equivalent to 3 passengers)
  // 7-seater: KSh 2,250 floor (equivalent to 5 passengers)
  // 14-seater: KSh 4,500 floor (equivalent to 10 passengers)
  let guaranteedFloorKSh = 0;
  if (cab.capacity <= 4) guaranteedFloorKSh = 1350;
  else if (cab.capacity <= 7) guaranteedFloorKSh = 2250;
  else guaranteedFloorKSh = 4500;

  if (!isHighStakesTrain) {
    return {
      qualifiesForMRG: false,
      actualGrossKSh,
      guaranteedFloorKSh,
      subsidyKSh: 0,
      explanation: 'MRG supply guarantees active during 08:00 AM & 22:00 PM departures.',
    };
  }

  const shortfall = guaranteedFloorKSh - actualGrossKSh;
  const subsidyKSh = shortfall > 0 ? shortfall : 0;

  return {
    qualifiesForMRG: true,
    actualGrossKSh,
    guaranteedFloorKSh,
    subsidyKSh,
    explanation: subsidyKSh > 0
      ? `Underwriting subsidy active: Msafiri covers KSh ${subsidyKSh.toLocaleString()} shortfall to meet KSh ${guaranteedFloorKSh.toLocaleString()} morning guarantee.`
      : `Guarantee achieved! Actual earnings (KSh ${actualGrossKSh.toLocaleString()}) meet or exceed the floor.`,
  };
}
