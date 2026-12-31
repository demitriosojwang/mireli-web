import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";
import { getPassengerSession } from "@/lib/session";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import {
  acceptServiceRequest,
  cancelServiceRequest,
  createServiceRequest,
  listPassengerServiceRequests,
} from "@/lib/bespoke/requests";
import {
  startServiceRequestPayment,
  verifyServiceRequestPayment,
} from "@/lib/bespoke/payment";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("service request failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "Service requests are temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** The signed-in passenger's own service requests. */
export async function GET() {
  try {
    const session = await getPassengerSession();
    if (!session) {
      return Response.json(
        { error: "Sign in to see your requests.", code: "UNAUTHENTICATED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    return Response.json({ requests: await listPassengerServiceRequests(session.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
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

/** create | accept | cancel */
export async function POST(req: Request) {
  try {
    const session = await getPassengerSession();
    if (!session) {
      return Response.json(
        { error: "Sign in to continue.", code: "UNAUTHENTICATED" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (!await enforceCityRideRateLimit(req, "service-request", 20)) {
      throw new DriverError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const payload = await body(req);
    const action = payload.action;
    if (action === "create") {
      const request = await createServiceRequest({
        service: payload.service,
        passengerId: session.id,
        contactName: payload.contactName,
        contactPhone: payload.contactPhone,
        contactEmail: payload.contactEmail,
        details: payload.details,
        note: payload.note,
      });
      return Response.json({ request }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    const id = typeof payload.id === "string" ? payload.id : "";
    if (action === "accept") {
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new DriverError(400, "INVALID_REQUEST", "Request id is invalid.");
      return Response.json({ request: await acceptServiceRequest({ id, passengerId: session.id }) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "cancel") {
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new DriverError(400, "INVALID_REQUEST", "Request id is invalid.");
      return Response.json({ request: await cancelServiceRequest({ id, passengerId: session.id }) }, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "pay") {
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new DriverError(400, "INVALID_REQUEST", "Request id is invalid.");
      const result = await startServiceRequestPayment({ requestId: id, passengerId: session.id, phone: payload.phone });
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    }
    if (action === "verify") {
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new DriverError(400, "INVALID_REQUEST", "Request id is invalid.");
      return Response.json(
        await verifyServiceRequestPayment({ requestId: id, passengerId: session.id }),
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    throw new DriverError(400, "INVALID_ACTION", "Choose create, accept, cancel, pay or verify.");
  } catch (error) {
    return errorResponse(error);
  }
}
