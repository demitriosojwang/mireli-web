import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import { createHireQuote } from "@/lib/hire/quote";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("hire quote failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "Hire quoting is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** Public Mireli Hire quote: hours + road distance priced on the approved Hire tariff. */
export async function POST(req: Request) {
  try {
    if (!await enforceCityRideRateLimit(req, "hire-quote", 30)) {
      return Response.json(
        { error: "Too many quote requests. Try again in a minute.", code: "RATE_LIMITED" },
        { status: 429, headers: { "Cache-Control": "no-store" } },
      );
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse((await readBoundedBody(req, 8_192)).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      throw new DriverError(400, "INVALID_JSON", "Invalid request body.");
    }
    const quote = await createHireQuote({
      distanceMeters: body.distanceMeters,
      distanceKm: body.distanceKm,
      hireHours: body.hireHours,
    });
    return Response.json({ quote }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
