import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const trainId = searchParams.get('trainId');
  const stageId = searchParams.get('stageId');
  const direction = searchParams.get('direction') || 'inbound';
  const minSeats = parseInt(searchParams.get('seats') || '1', 10);

  const whereClause: Record<string, unknown> = {
    direction,
    status: 'filling',
    charterLocked: false,
  };

  if (trainId) whereClause.trainScheduleId = trainId;
  if (stageId) whereClause.stageId = stageId;

  const vehicles = await db.vehicle.findMany({
    where: whereClause,
    include: {
      driverProfile: {
        include: { user: true },
      },
      stage: true,
    },
  });

  // Map to Cab domain model
  const cabs = vehicles
    .filter(v => v.capacity - v.bookedSeats >= minSeats)
    .map(v => ({
      id: v.id,
      driverName: v.driverProfile?.user.name || 'Driver',
      driverRating: v.driverProfile?.rating || 4.8,
      plateNumber: v.plateNumber,
      cabType: v.cabType,
      capacity: v.capacity,
      stageId: v.stageId,
      trainId: v.trainScheduleId,
      direction: v.direction,
      bookedSeats: v.bookedSeats,
      status: v.status,
      baseFare: v.baseFare,
      currentFare: v.currentFare,
      charterLocked: v.charterLocked,
    }));

  return NextResponse.json({ cabs });
}
