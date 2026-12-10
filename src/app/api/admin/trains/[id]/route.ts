import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireRole } from '@/lib/server-auth';

export const dynamic = 'force-dynamic';

/**
 * PATCH /api/admin/trains/:id — set delayMinutes / status for a train.
 * Body: { delayMinutes?, status? } — at least one is required.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;
  const session = auth.session;

  const { id } = await params;

  try {
    const body = await req.json().catch(() => ({}));
    const delayMinutes = Number.isFinite(Number(body?.delayMinutes))
      ? Math.max(0, Math.min(600, Math.round(Number(body.delayMinutes))))
      : null;
    const status = ['on_time', 'delayed', 'cancelled'].includes(body?.status) ? body.status : null;

    if (delayMinutes === null && status === null) {
      return NextResponse.json({ error: 'delayMinutes or status is required' }, { status: 400 });
    }

    const train = await db.trainSchedule.findUnique({ where: { id } });
    if (!train) {
      return NextResponse.json({ error: 'Train not found' }, { status: 404 });
    }

    const nextStatus = status ?? (delayMinutes !== null && delayMinutes > 0 ? 'delayed' : train.status);

    const updated = await db.trainSchedule.update({
      where: { id },
      data: {
        ...(delayMinutes !== null ? { delayMinutes } : {}),
        ...(status !== null ? { status } : { status: nextStatus }),
      },
    });

    await db.auditLog
      .create({
        data: {
          actorId: session.user.id,
          actorName: session.user.name ?? session.user.id,
          actorRole: 'admin',
          action: 'admin.train.update',
          entityType: 'train',
          entityId: id,
          metadata: JSON.stringify({ delayMinutes, status, previous: { delayMinutes: train.delayMinutes, status: train.status } }),
        },
      })
      .catch(() => undefined);

    return NextResponse.json({ success: true, train: updated });
  } catch (err) {
    console.error('Train update error:', err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
