import { listServiceCatalogue } from "@/lib/city-rides/service";
import { isServicePubliclyAvailable } from "@/lib/services/catalogue";

export const runtime = "nodejs";

/**
 * Public, read-only service availability. Only services that are implemented,
 * approved AND enabled in the catalogue are returned. The public app shows
 * what is ready to book, not what is planned: anything not open yet is
 * omitted rather than advertised as a roadmap.
 */
export async function GET() {
  try {
    const catalogue = await listServiceCatalogue();
    const services = catalogue
      .filter((entry) => isServicePubliclyAvailable(entry))
      .map((entry) => ({
        key: entry.key,
        name: entry.name,
        description: entry.description,
        rolloutPhase: entry.rolloutPhase,
        regions: entry.regions,
        available: true,
        status: "available",
      }));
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
