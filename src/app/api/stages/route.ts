import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

/** Stages — always from the DB (canonical rows are created by prisma/seed.ts). */
export async function GET() {
  const stages = await db.stage.findMany({
    where: { isActive: true },
    include: {
      vehicles: {
        where: { status: 'filling' },
      },
    },
  });
  return NextResponse.json({ stages });
}
