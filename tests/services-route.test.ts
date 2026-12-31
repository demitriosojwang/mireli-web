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
  it("reports only built, approved and enabled services as available", async () => {
    mocks.listServiceCatalogue.mockResolvedValue(catalogue({
      sgr: { enabled: true, approvalStatus: "approved", regions: ["Mombasa"] },
      airport: { enabled: false, approvalStatus: "approved" },
      ride: { enabled: true, approvalStatus: "approved", regions: ["Mombasa", "Diani"] },
      // Even a misconfigured row for an unbuilt service must never become public.
      reserve: { enabled: true, approvalStatus: "approved" },
      hire: { enabled: true, approvalStatus: "approved" },
      executive: { enabled: true, approvalStatus: "approved" },
    }));

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.services).toHaveLength(14);

    const byKey = Object.fromEntries(body.services.map((service: { key: string }) => [service.key, service]));
    expect(byKey.sgr).toMatchObject({ available: true, status: "available", regions: ["Mombasa"] });
    expect(byKey.ride).toMatchObject({ available: true, status: "available", regions: ["Mombasa", "Diani"] });
    expect(byKey.airport).toMatchObject({ available: false, status: "disabled" });
    expect(byKey.reserve).toMatchObject({ available: true, status: "available" });
    expect(byKey.hire).toMatchObject({ available: true, status: "available" });
    expect(byKey.executive).toMatchObject({ available: true, status: "available" });

    const unbuilt = body.services.filter((service: { key: string }) => !(SERVICE_DEFINITIONS.find((d) => d.key === service.key)?.implemented));
    expect(unbuilt).toHaveLength(1);
    expect(unbuilt[0].key).toBe("fleet");
    expect(unbuilt.every((service: { available: boolean; status: string }) => !service.available && service.status === "planned")).toBe(true);
  });

  it("distinguishes awaiting approval from disabled for built services", async () => {
    mocks.listServiceCatalogue.mockResolvedValue(catalogue({
      sgr: { enabled: true, approvalStatus: "approved" },
      airport: { enabled: true, approvalStatus: "approved" },
      ride: { enabled: false, approvalStatus: "draft" },
    }));

    const response = await GET();
    const body = await response.json();
    const byKey = Object.fromEntries(body.services.map((service: { key: string }) => [service.key, service]));

    expect(byKey.ride).toMatchObject({ available: false, status: "awaiting_approval" });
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
