import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";
import { db } from "@/lib/db";
import { scheduleShuttleDeparture, listShuttleDepartures } from "@/lib/shuttle/service";

export const runtime = "nodejs";

/** Mireli Shuttle routes and their scheduled departures, for finance/admin. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const date = new URL(req.url).searchParams.get("date");
    const routes = await db.route.findMany({
      where: { serviceKind: "shuttle" },
      orderBy: { name: "asc" },
      select: { id: true, name: true, durationMinutes: true, active: true },
    });
    const departures = date ? await listShuttleDepartures({ date }) : [];
    return financeJsonResponse({ routes, departures });
  } catch (error) {
    return financeError(error);
  }
}

/** Schedule one shuttle departure on a shuttle route. */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    if (body.action !== "schedule") throw new DriverError(400, "INVALID_ACTION", "Unknown shuttle action.");
    const departure = await scheduleShuttleDeparture({
      routeId: body.routeId,
      direction: body.direction,
      departureAt: body.departureAt,
      capacity: body.capacity,
      actor: { id: session.id, name: session.identifier || session.name },
    });
    return financeJsonResponse({ departure });
  } catch (error) {
    return financeError(error);
  }
}
