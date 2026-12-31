import { beforeEach, describe, expect, it, vi } from "vitest";
import { SERVICE_DEFINITIONS } from "@/lib/services/catalogue";

const mocks = vi.hoisted(() => ({
  listServiceCatalogue: vi.fn(),
}));

vi.mock("@/lib/city-rides/service", () => ({
  listServiceCatalogue: mocks.listServiceCatalogue,
}));

import { GET } from "@/app/api/services/route";

const catalogue = (overrides: Record<string, { enabled?: boolean; approvalStatus?: string; regions?: string[] }> = {}) =>
  SERVICE_DEFINITIONS.map((definition) => ({
    key: definition.key,
    name: definition.name,
    description: definition.description,
    rolloutPhase: definition.rolloutPhase,
    implemented: definition.implemented,
    enabled: overrides[definition.key]?.enabled ?? false,
    approvalStatus: overrides[definition.key]?.approvalStatus ?? "draft",
    regions: overrides[definition.key]?.regions ?? [],
  }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("public service availability (/api/services)", () => {
  it("returns only the services that are ready to book, never the roadmap", async () => {
    mocks.listServiceCatalogue.mockResolvedValue(catalogue({
      sgr: { enabled: true, approvalStatus: "approved", regions: ["Mombasa"] },
      airport: { enabled: false, approvalStatus: "approved" },
      ride: { enabled: true, approvalStatus: "approved", regions: ["Mombasa", "Diani"] },
      // A built service the catalogue has not opened yet must not be advertised.
      reserve: { enabled: true, approvalStatus: "draft" },
      hire: { enabled: false, approvalStatus: "approved" },
    }));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Only sgr and ride are built, approved and enabled.
    expect(body.services.map((s: { key: string }) => s.key).sort()).toEqual(["ride", "sgr"]);

    const byKey = Object.fromEntries(body.services.map((service: { key: string }) => [service.key, service]));
    expect(byKey.sgr).toMatchObject({ available: true, status: "available", regions: ["Mombasa"] });
    expect(byKey.ride).toMatchObject({ available: true, status: "available", regions: ["Mombasa", "Diani"] });
    // Nothing that is not ready leaks into the payload.
    expect(byKey.airport).toBeUndefined();
    expect(byKey.reserve).toBeUndefined();
    expect(byKey.hire).toBeUndefined();
    expect(byKey.fleet).toBeUndefined();
  });

  it("returns an empty list when nothing is open yet, not planned services", async () => {
    mocks.listServiceCatalogue.mockResolvedValue(catalogue({
      sgr: { enabled: false, approvalStatus: "approved" },
      ride: { enabled: false, approvalStatus: "draft" },
    }));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.services).toEqual([]);
  });

  it("does not leak internals when the catalogue cannot be read", async () => {
    mocks.listServiceCatalogue.mockRejectedValue(new Error("relation \"ServiceCatalogueEntry\" does not exist at 10.0.0.5"));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({
      error: "Service availability is temporarily unavailable.",
      code: "SERVICE_UNAVAILABLE",
      services: [],
    });
    expect(JSON.stringify(body)).not.toContain("10.0.0.5");
    log.mockRestore();
  });
});
