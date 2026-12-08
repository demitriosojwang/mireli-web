import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAdminSession } from "@/lib/session";
import { runOperationalTick } from "@/lib/engine";

/** Credits — outstanding platform liability, never cashed out. */
export async function GET() {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await runOperationalTick();

  const now = new Date();
  const activeWhere = { status: "active", expiresAt: { gt: now } };
  const [credits, liability, activeCount, redeemedCount, expiredCount] = await Promise.all([
    db.credit.findMany({
      orderBy: { issuedAt: "desc" },
      take: 200,
      include: { passenger: true },
    }),
    db.credit.aggregate({ where: activeWhere, _sum: { amount: true } }),
    db.credit.count({ where: activeWhere }),
    db.credit.count({ where: { status: "redeemed" } }),
    db.credit.count({ where: { OR: [{ status: "expired" }, { status: "active", expiresAt: { lte: now } }] } }),
  ]);

  return NextResponse.json({
    liability: liability._sum.amount ?? 0,
    counts: {
      active: activeCount,
      redeemed: redeemedCount,
      expired: expiredCount,
    },
    credits: credits.map((c) => ({
      id: c.id,
      passenger: c.passenger.name,
      phone: c.passenger.phone,
      amount: c.amount,
      initialAmount: c.initialAmount,
      status: c.status === "active" && c.expiresAt <= now ? "expired" : c.status,
      note: c.note,
      sourceBookingId: c.sourceBookingId,
      issuedAt: c.issuedAt,
      expiresAt: c.expiresAt,
      redeemedBookingId: c.redeemedBookingId,
    })),
  });
}
