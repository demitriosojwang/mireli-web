import { listServiceCatalogue } from "@/lib/city-rides/service";
import { isServicePubliclyAvailable } from "@/lib/services/catalogue";

export const runtime = "nodejs";

/**
 * Public, read-only service availability. Only services that are implemented,
 * approved AND enabled in the catalogue are reported as available; everything
 * else is listed truthfully as not yet open (no placeholder bookability).
 */
export async function GET() {
  try {
    const catalogue = await listServiceCatalogue();
    const services = catalogue.map((entry) => {
      const available = isServicePubliclyAvailable(entry);
      return {
        key: entry.key,
        name: entry.name,
        description: entry.description,
        rolloutPhase: entry.rolloutPhase,
        regions: entry.regions,
        available,
        status: available
          ? "available"
          : !entry.implemented
            ? "planned"
            : entry.approvalStatus !== "approved"
              ? "awaiting_approval"
              : "disabled",
      };
    });
    return Response.json(
      { services, generatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("public service catalogue failed", error instanceof Error ? error.message : "unknown error");
    return Response.json(
      { error: "Service availability is temporarily unavailable.", code: "SERVICE_UNAVAILABLE", services: [] },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
