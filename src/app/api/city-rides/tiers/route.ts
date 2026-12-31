import { availableCityRideTiers } from "@/lib/city-rides/tiers";
import { DriverError } from "@/lib/driver/errors";

export const runtime = "nodejs";

function errorResponse(error: unknown) {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("city ride tiers failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "Ride tiers are temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/** Public list of priced city-ride tiers (only enabled tiers with an approved active tariff). */
export async function GET() {
  try {
    const tiers = await availableCityRideTiers();
    return Response.json(
      {
        tiers: tiers.map((tier) => ({
          key: tier.key,
          name: tier.name,
          description: tier.description,
          seats: tier.seats,
        })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
