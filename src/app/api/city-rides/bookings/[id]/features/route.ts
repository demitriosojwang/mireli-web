import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";
import { getPassengerSession } from "@/lib/session";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import {
  cancelCityRide,
  cityRideMessages,
  cityRideTracking,
  requestCityRideCall,
  sendCityRideMessage,
  submitCityRideRating,
} from "@/lib/city-rides/features";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("city ride feature failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "This City Ride action is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

async function passenger() {
  const session = await getPassengerSession();
  if (!session) throw new DriverError(401, "UNAUTHENTICATED", "Sign in to manage this City Ride.");
  return { role: "passenger" as const, id: session.id };
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse((await readBoundedBody(req, 16_384)).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new DriverError(400, "INVALID_JSON", "Invalid request body.");
  }
}

function idOf(value: string) {
  if (!/^[A-Za-z0-9_-]{4,80}$/.test(value)) {
    throw new DriverError(400, "INVALID_BOOKING", "City Ride booking id is invalid.");
  }
  return value;
}

/** Live tracking + driver details for the ride's own passenger. */
export async function GET(req: Request, { params }: Params) {
  try {
    const actor = await passenger();
    const id = idOf((await params).id);
    if (!await enforceCityRideRateLimit(req, "feature-read", 60)) {
      throw new DriverError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const view = new URL(req.url).searchParams.get("view");
    if (view === "messages") {
      return Response.json(await cityRideMessages({ bookingId: id, actor }), { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(await cityRideTracking({ bookingId: id, actor }), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

/** cancel | rate | message | call */
export async function POST(req: Request, { params }: Params) {
  try {
    const actor = await passenger();
    const id = idOf((await params).id);
    if (!await enforceCityRideRateLimit(req, "feature-write", 30)) {
      throw new DriverError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const payload = await body(req);
    const action = payload.action;
    if (action === "cancel") {
      return Response.json(await cancelCityRide({ bookingId: id, actor, reason: payload.reason }), { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "rate") {
      return Response.json(await submitCityRideRating({ bookingId: id, actor, stars: payload.stars, comment: payload.comment }), { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "message") {
      return Response.json(await sendCityRideMessage({ bookingId: id, actor, body: payload.body }), { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "call") {
      return Response.json(await requestCityRideCall({ bookingId: id, actor }), { headers: { "Cache-Control": "no-store" } });
    }
    throw new DriverError(400, "INVALID_ACTION", "Choose cancel, rate, message or call.");
  } catch (error) {
    return errorResponse(error);
  }
}
