import { DriverError } from "@/lib/driver/errors";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { getPassengerSession } from "@/lib/session";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import { newCityRideShareToken } from "@/lib/city-rides/features";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("city ride share failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "Sharing this trip is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** Create (or reuse) a read-only share-trip link for the passenger's own active ride. */
export async function POST(req: Request, { params }: Params) {
  try {
    const session = await getPassengerSession();
    if (!session) throw new DriverError(401, "UNAUTHENTICATED", "Sign in to share this trip.");
    if (!await enforceCityRideRateLimit(req, "share", 10)) {
      throw new DriverError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const { id } = await params;
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
      throw new DriverError(400, "INVALID_BOOKING", "City Ride booking id is invalid.");
    }
    const booking = await db.cityRideBooking.findUnique({ where: { id } });
    if (!booking) throw new DriverError(404, "RIDE_NOT_FOUND", "This City Ride was not found.");
    if (booking.passengerId !== session.id) {
      throw new DriverError(403, "RIDE_FORBIDDEN", "This City Ride does not belong to you.");
    }
    if (!["confirmed", "driver_assigned", "in_progress"].includes(booking.status)) {
      throw new DriverError(409, "RIDE_NOT_SHAREABLE", "Sharing is available only while the ride is active.");
    }
    let token = booking.shareToken;
    if (!token) {
      token = newCityRideShareToken();
      await db.cityRideBooking.update({ where: { id: booking.id }, data: { shareToken: token } });
      await audit({
        actorId: session.id,
        actorName: session.name,
        actorRole: "passenger",
        action: "city_ride.share_created",
        entity: "city_ride_booking",
        entityId: booking.id,
      });
    }
    return Response.json({ token, path: `/ride/track/${token}` }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
