import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

/** Train schedules — always from the DB (canonical rows are created by prisma/seed.ts). */
export async function GET() {
  const trains = await db.trainSchedule.findMany({
    orderBy: { time: 'asc' },
  });
  return NextResponse.json({ trains });
}
