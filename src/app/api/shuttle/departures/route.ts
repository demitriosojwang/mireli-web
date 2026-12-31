import { DriverError } from "@/lib/driver/errors";
import { listShuttleDepartures } from "@/lib/shuttle/service";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("shuttle departures failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "Shuttle departures are temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** Public: bookable Mireli Shuttle departures for a date. */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const date = url.searchParams.get("date") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new DriverError(400, "INVALID_DATE", "Choose a travel date.");
    }
    const routeId = url.searchParams.get("routeId");
    return Response.json(
      { departures: await listShuttleDepartures({ date, routeId }) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
