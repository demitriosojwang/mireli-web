// Dynamic Traffic & Chokepoint Engine for Mombasa Coastal Corridor
// Models real-world bottlenecks: Likoni Ferry crossing queues and Makupa Causeway congestion.

import type { Stage } from './types';

export type FerryStatus = {
  waitMinutes: number;
  operationalVessels: number;
  congestionLevel: 'low' | 'moderate' | 'high' | 'severe';
  alertMessage: string;
};

// 1. Dynamic Likoni Ferry Crossing Delay
// South Coast passengers heading to Miritini MUST cross the Likoni channel.
// Wait times fluctuate between 15 mins (off-peak, 4 ferries) and 45 mins (peak, 2-3 ferries, long vehicle queues).
export function getLikoniFerryStatus(epochMs: number = Date.now()): FerryStatus {
  const date = new Date(epochMs);
  const hour = date.getHours();
  const minute = date.getMinutes();
  const timeVal = hour + minute / 60;

  // Morning peak: 06:30 - 09:00 (South Coast commuters heading to island/mainland)
  if (timeVal >= 6.5 && timeVal <= 9.0) {
    return {
      waitMinutes: 40,
      operationalVessels: 3,
      congestionLevel: 'high',
      alertMessage: 'Heavy vehicular queues on Likoni side. Ferry wait buffer: ~40 min.',
    };
  }

  // Evening peak: 16:30 - 19:30 (Island commuters returning to South Coast)
  if (timeVal >= 16.5 && timeVal <= 19.5) {
    return {
      waitMinutes: 35,
      operationalVessels: 3,
      congestionLevel: 'high',
      alertMessage: 'Peak evening traffic across channel. Ferry wait buffer: ~35 min.',
    };
  }

  // Midday rush (lunch & school transit): 12:30 - 14:00
  if (timeVal >= 12.5 && timeVal <= 14.0) {
    return {
      waitMinutes: 25,
      operationalVessels: 4,
      congestionLevel: 'moderate',
      alertMessage: 'Moderate ferry queue. Ferry wait buffer: ~25 min.',
    };
  }

  // Late night / early morning (03:00 - 05:30: Night Train arrival rush)
  if (timeVal >= 3.0 && timeVal <= 5.5) {
    return {
      waitMinutes: 30,
      operationalVessels: 2, // Fewer night vessels operating
      congestionLevel: 'moderate',
      alertMessage: 'Night ferry schedule (2 vessels active). Wait buffer: ~30 min.',
    };
  }

  // Off-peak normal flow
  return {
    waitMinutes: 18,
    operationalVessels: 4,
    congestionLevel: 'low',
    alertMessage: 'Normal ferry operations (4 vessels active). Typical crossing buffer: ~18 min.',
  };
}

// 2. Makupa Causeway / Changamwe Interchange Congestion
// The critical junction entering Mombasa mainland towards Miritini SGR Terminus
export function getMakupaCausewayDelayMin(epochMs: number = Date.now()): number {
  const hour = new Date(epochMs).getHours();
  // Morning rush (07:00 - 09:30) & Evening rush (16:30 - 19:00)
  if ((hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 19)) {
    return 15; // 15 minutes congestion buffer
  }
  return 5;
}

// 3. Consolidated Real-World Travel Time
export function computeTotalStageTravelTime(stage: Stage, leaveAtMs: number): {
  baseTravelMin: number;
  ferryBufferMin: number;
  causewayBufferMin: number;
  totalTravelMin: number;
  ferryStatus?: FerryStatus;
} {
  const isSouthCoast = stage.coast === 'south';
  const causewayBufferMin = getMakupaCausewayDelayMin(leaveAtMs);
  let ferryBufferMin = 0;
  let ferryStatus: FerryStatus | undefined;

  if (isSouthCoast) {
    ferryStatus = getLikoniFerryStatus(leaveAtMs);
    ferryBufferMin = ferryStatus.waitMinutes;
  }

  const totalTravelMin = stage.travelMin + causewayBufferMin + ferryBufferMin;

  return {
    baseTravelMin: stage.travelMin,
    ferryBufferMin,
    causewayBufferMin,
    totalTravelMin,
    ferryStatus,
  };
}
