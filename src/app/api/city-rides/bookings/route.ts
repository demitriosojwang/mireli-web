import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";
import { getPassengerSession } from "@/lib/session";
import { createCityRideBooking, listPassengerCityRideBookings } from "@/lib/city-rides/service";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  }
  console.error("city ride booking failed", error instanceof Error ? error.message : "unknown error");
  return Response.json({ error: "City Ride booking is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" }, { status: 503, headers: { "Cache-Control": "no-store" } });
}

/** The signed-in passenger's City Ride bookings. */
export async function GET() {
  try {
    const session = await getPassengerSession();
    if (!session) {
      return Response.json({ error: "Sign in to see your City Rides.", code: "UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ bookings: await listPassengerCityRideBookings(session.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Confirm a quote into a City Ride booking, keeping the quoted three figures. */
export async function POST(req: Request) {
  try {
    const session = await getPassengerSession();
    if (!session) {
      return Response.json({ error: "Sign in to book a City Ride.", code: "UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    if (!await enforceCityRideRateLimit(req, "booking", 15)) {
      return Response.json({ error: "Too many booking attempts. Try again in a minute.", code: "RATE_LIMITED" }, { status: 429, headers: { "Cache-Control": "no-store" } });
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse((await readBoundedBody(req, 16_384)).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      throw new DriverError(400, "INVALID_JSON", "Invalid request body.");
    }
    const booking = await createCityRideBooking({ ...body, passengerId: session.id } as Parameters<typeof createCityRideBooking>[0]);
    return Response.json({ booking }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
