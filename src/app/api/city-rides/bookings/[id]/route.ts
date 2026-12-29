import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";
import { getPassengerSession } from "@/lib/session";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import { startCityRidePayment, verifyCityRidePayment } from "@/lib/city-rides/payment";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("city ride payment failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "City Ride payment is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** City Ride passenger actions: pay (M-Pesa STK push) and verify. */
export async function POST(req: Request, { params }: Params) {
  try {
    const session = await getPassengerSession();
    if (!session) {
      return Response.json(
        { error: "Sign in to pay for your City Ride.", code: "UNAUTHENTICATED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!await enforceCityRideRateLimit(req, "payment", 15)) {
      return Response.json(
        { error: "Too many payment attempts. Try again in a minute.", code: "RATE_LIMITED" },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }
    const { id } = await params;
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) {
      throw new DriverError(400, "INVALID_BOOKING", "City Ride booking id is invalid.");
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse((await readBoundedBody(req, 8_192)).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      throw new DriverError(400, "INVALID_JSON", "Invalid request body.");
    }
    const action = body.action;
    if (action === "pay") {
      const result = await startCityRidePayment({ bookingId: id, passengerId: session.id, phone: body.phone });
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "verify") {
      const result = await verifyCityRidePayment({ bookingId: id, passengerId: session.id });
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    throw new DriverError(400, "INVALID_ACTION", "Choose pay or verify.");
  } catch (error) {
    return errorResponse(error);
  }
}
