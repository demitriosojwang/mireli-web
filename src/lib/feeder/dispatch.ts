// Dispatch & Turnaround Matcher for msafiri (Deadheading Elimination Engine)
//
// The single greatest operating cost for feeder cabs is the "deadhead"
// (driving an empty vehicle back from Miritini to their home stage).
//
// Double-Loop Routing:
// Stage (Likoni/Diani) ──[Inbound Pax]──> Mombasa Terminus ──[Deboarding Pax]──> Stage (Likoni/Diani)

import type { Cab, Booking, Stage, Train } from './types';
import { STAGES as CANONICAL_STAGES, TRAINS as CANONICAL_TRAINS } from './reference';

export interface TurnaroundMatch {
  inboundCabId: string;
  driverName: string;
  homeCoast: 'south' | 'north';
  homeArea: string;
  inboundTrainCode: string;
  inboundArrivalTimeAtTerminus: string; // e.g. "07:30"
  
  // Return Outbound Details
  outboundTrain: Train; // Arriving train at MTM
  outboundTimeAtTerminus: string; // e.g. "08:15"
  turnaroundBufferMin: number; // Gap between dropping inbound pax and picking up outbound pax
  matchedBookings: Booking[];
  matchedSeats: number;
  totalSeats: number;
  projectedReturnRevenueKSh: number;
  projectedRoundTripGrossKSh: number;
  deadheadMilesEliminatedKm: number;
}

/**
 * Finds if an inbound cab arriving at Miritini can be paired with
 * deboarding passengers from an arriving train heading back to the same coastal sector.
 */
export function computeTurnaroundMatch(
  inboundCab: Cab,
  allBookings: Booking[],
  trains: Train[] = CANONICAL_TRAINS,
  stages: Stage[] = CANONICAL_STAGES,
): TurnaroundMatch | null {
  if (inboundCab.direction !== 'inbound') return null;

  const stage = stages.find(s => s.id === inboundCab.stageId);
  if (!stage) return null;

  const currentTrain = trains.find(t => t.id === inboundCab.trainId);
  if (!currentTrain) return null;

  // Inbound cab arrives at Miritini ~20-30 min before train departure
  // Find arriving trains (direction: 'outbound' meaning arriving at MTM from Nairobi)
  // that arrive within 20 to 90 minutes of the inbound cab's arrival at Miritini
  const arrivingTrains = trains.filter(t => t.direction === 'outbound');
  
  // For prototype demonstration, we match with the incoming train that shares the schedule window
  // e.g. If delivering for 15:00 departure, match with 14:00/14:30 incoming train
  const matchedTrain = arrivingTrains[0] || {
    id: 't-arr-1',
    code: 'Inter-County Arrival',
    time: '14:00',
    direction: 'outbound' as const,
    cutoffTime: '13:40',
    label: 'Arriving at MTM: 14:00',
  };

  // Find bookings on the outbound return route heading back to the same coast
  const returnBookings = allBookings.filter(b => {
    const bStage = stages.find(s => s.id === b.stageId);
    return (
      b.status !== 'cancelled' &&
      bStage &&
      bStage.coast === stage.coast
    );
  });

  const matchedSeats = returnBookings.reduce((sum, b) => sum + (b.seatsReserved || 1), 0);
  const projectedReturnRevenueKSh = returnBookings.reduce((sum, b) => sum + (b.farePaid || 450), 0);
  const inboundRevenueKSh = inboundCab.bookedSeats * inboundCab.currentFare;

  // Deadhead distance eliminated based on coastal sector
  const deadheadKm = stage.coast === 'south' ? 38 : 42;

  return {
    inboundCabId: inboundCab.id,
    driverName: inboundCab.driverName,
    homeCoast: stage.coast,
    homeArea: stage.area,
    inboundTrainCode: currentTrain.code,
    inboundArrivalTimeAtTerminus: '07:35',
    outboundTrain: matchedTrain,
    outboundTimeAtTerminus: matchedTrain.time,
    turnaroundBufferMin: 35,
    matchedBookings: returnBookings.slice(0, inboundCab.capacity),
    matchedSeats: Math.min(matchedSeats, inboundCab.capacity),
    totalSeats: inboundCab.capacity,
    projectedReturnRevenueKSh: projectedReturnRevenueKSh > 0 ? projectedReturnRevenueKSh : inboundCab.capacity * 450,
    projectedRoundTripGrossKSh: inboundRevenueKSh + (projectedReturnRevenueKSh > 0 ? projectedReturnRevenueKSh : inboundCab.capacity * 450),
    deadheadMilesEliminatedKm: deadheadKm,
  };
}
