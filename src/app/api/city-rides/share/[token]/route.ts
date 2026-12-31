import { DriverError } from "@/lib/driver/errors";
import { enforceCityRideRateLimit } from "@/lib/city-rides/rate-limit";
import { cityRideShareView } from "@/lib/city-rides/features";

export const runtime = "nodejs";

type Params = { params: Promise<{ token: string }> };

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("city ride share view failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "This shared trip is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** Public read-only view of a shared trip: status and a fresh marker only, no PII. */
export async function GET(req: Request, { params }: Params) {
  try {
    if (!await enforceCityRideRateLimit(req, "share-view", 60)) {
      throw new DriverError(429, "RATE_LIMITED", "Too many requests. Try again in a minute.");
    }
    const { token } = await params;
    return Response.json(await cityRideShareView(token), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
