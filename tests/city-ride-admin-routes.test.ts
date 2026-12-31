import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { DriverError } from "@/lib/driver/errors";

const mocks = vi.hoisted(() => {
  const transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    fareRule: {
      findFirst: mocks.fareRuleFindFirst,
      findUnique: mocks.fareRuleFindUnique,
      create: mocks.fareRuleCreate,
      update: mocks.fareRuleUpdate,
      updateMany: mocks.fareRuleUpdateMany,
    },
  }));
  return {
    fareRuleFindMany: vi.fn(),
    fareRuleFindFirst: vi.fn(),
    fareRuleFindUnique: vi.fn(),
    fareRuleCreate: vi.fn(),
    fareRuleUpdate: vi.fn(),
    fareRuleUpdateMany: vi.fn(),
    catalogueFindMany: vi.fn(),
    catalogueFindUnique: vi.fn(),
    catalogueUpdate: vi.fn(),
    fareQuoteCreate: vi.fn(),
    transaction,
    requireReviewer: vi.fn(),
    audit: vi.fn(),
  };
});

vi.mock("@/lib/db", () => ({
  db: {
    fareRule: {
      findMany: mocks.fareRuleFindMany,
      findFirst: mocks.fareRuleFindFirst,
      findUnique: mocks.fareRuleFindUnique,
      create: mocks.fareRuleCreate,
      update: mocks.fareRuleUpdate,
      updateMany: mocks.fareRuleUpdateMany,
    },
    serviceCatalogueEntry: {
      findMany: mocks.catalogueFindMany,
      findUnique: mocks.catalogueFindUnique,
      update: mocks.catalogueUpdate,
    },
    fareQuote: { create: mocks.fareQuoteCreate },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/driver/review", () => ({ requireReviewer: mocks.requireReviewer }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { GET as getPricing, POST as postPricing } from "@/app/api/admin/pricing/route";
import { POST as postService } from "@/app/api/admin/services/route";

const reviewer = { id: "rev-1", name: "Finance Reviewer", role: "admin", identifier: "finance@mireli.test", exp: Date.now() + 60_000 };
const pilotJson = JSON.stringify({
  perKmRateMinor: 10_000,
  minimumDriverFareMinor: 25_000,
  accessFeeBps: 800,
  minimumAccessFeeMinor: 5_000,
  roundingIncrementMinor: 1_000,
});
const draftRule = {
  id: "rule-1", service: "city_ride", version: 1, status: "draft", active: false,
  parametersJson: pilotJson, currency: "KES", createdBy: "system:migration",
  approvedBy: null, approvedAt: null, activatedBy: null, activatedAt: null,
  note: null, createdAt: new Date("2026-12-29T08:00:00Z"),
};

function req(body: Record<string, unknown>) {
  return new NextRequest("https://mireli.test/api/admin/pricing", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "https://mireli.test" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireReviewer.mockResolvedValue(reviewer);
  mocks.audit.mockResolvedValue(undefined);
  mocks.fareRuleFindMany.mockResolvedValue([draftRule]);
  mocks.fareRuleFindFirst.mockResolvedValue(null);
  mocks.catalogueFindMany.mockResolvedValue([]);
});

afterEach(() => vi.restoreAllMocks());

describe("admin City Ride pricing API", () => {
  it("rejects unauthenticated pricing reads", async () => {
    mocks.requireReviewer.mockRejectedValue(new DriverError(401, "UNAUTHENTICATED", "Sign in to compliance."));
    const response = await getPricing(new Request("https://mireli.test/api/admin/pricing"));
    expect(response.status).toBe(401);
    expect(mocks.fareRuleFindMany).not.toHaveBeenCalled();
  });

  it("returns the draft pilot and 100-ride sample without calling it profit", async () => {
    const response = await getPricing(new Request("https://mireli.test/api/admin/pricing"));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.activeRule).toBeNull();
    expect(payload.preview.source).toBe("draft_pilot_illustration");
    expect(payload.preview.sample).toMatchObject({
      rides: 100,
      collectedMinor: 7_600_000,
      driverPayableMinor: 7_000_000,
      grossAccessFeeRevenueMinor: 600_000,
      collected: "KSh 76,000",
      driverPayable: "KSh 70,000",
      grossAccessFeeRevenue: "KSh 6,000",
    });
    expect(payload.preview.sample.note).toContain("not net profit");
  });

  it("creates a new draft version that stays inactive", async () => {
    mocks.fareRuleFindFirst.mockResolvedValue({ version: 1 });
    mocks.fareRuleCreate.mockResolvedValue({ ...draftRule, id: "rule-2", version: 2 });
    const response = await postPricing(req({
      action: "create_draft",
      perKmRateMinor: 10_000,
      minimumDriverFareMinor: 25_000,
      accessFeeBps: 800,
      minimumAccessFeeMinor: 5_000,
      roundingIncrementMinor: 1_000,
    }));
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.rule.version).toBe(2);
    expect(payload.rule.active).toBe(false);
    expect(mocks.fareRuleCreate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ service: "city_ride", version: 2, status: "draft", active: false }),
    }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pricing.city_ride.draft" }));
  });

  it("rejects invalid tariff parameters with a 400", async () => {
    const response = await postPricing(req({
      action: "create_draft",
      parameters: { perKmRateMinor: -100, minimumDriverFareMinor: 25_000, accessFeeBps: 800, minimumAccessFeeMinor: 5_000, roundingIncrementMinor: 1_000 },
    }));
    expect(response.status).toBe(400);
    expect(mocks.fareRuleCreate).not.toHaveBeenCalled();
  });

  it("does not activate a draft that has not been approved", async () => {
    mocks.fareRuleFindUnique.mockResolvedValue(draftRule);
    const response = await postPricing(req({ action: "activate", ruleId: "rule-1" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "RULE_NOT_APPROVED" });
    expect(mocks.fareRuleUpdate).not.toHaveBeenCalled();
  });

  it("approves a draft without making it live", async () => {
    mocks.fareRuleFindUnique.mockResolvedValue(draftRule);
    mocks.fareRuleUpdate.mockResolvedValue({ ...draftRule, status: "approved", active: false, approvedBy: reviewer.name, approvedAt: new Date() });
    const response = await postPricing(req({ action: "approve", ruleId: "rule-1" }));
    expect(response.status).toBe(200);
    expect(mocks.fareRuleUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "approved" }),
    }));
  });
});

describe("admin service catalogue API", () => {
  const rideEntry = {
    key: "ride",
    name: "Mireli Ride",
    description: "Immediate point-to-point city rides priced per kilometre with a minimum fare.",
    rolloutPhase: 2,
    enabled: false,
    approvalStatus: "draft",
    regionsJson: "[]",
    updatedBy: null,
  };

  it("refuses to approve or enable an unimplemented service", async () => {
    mocks.catalogueFindUnique.mockResolvedValue({ ...rideEntry, key: "fleet" });
    const response = await postService(req({ key: "fleet", action: "approve" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "SERVICE_NOT_IMPLEMENTED" });
    expect(mocks.catalogueUpdate).not.toHaveBeenCalled();
  });

  it("approves City Ride from draft without enabling it for the pilot", async () => {
    mocks.catalogueFindUnique.mockResolvedValue(rideEntry);
    mocks.catalogueUpdate.mockResolvedValue({ ...rideEntry, approvalStatus: "approved", updatedBy: reviewer.name });
    const response = await postService(req({ key: "ride", action: "approve" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      service: { key: "ride", implemented: true, approvalStatus: "approved", enabled: false },
    });
    expect(mocks.catalogueUpdate).toHaveBeenCalledWith({
      where: { key: "ride" },
      data: { approvalStatus: "approved", updatedBy: reviewer.identifier },
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "catalogue.service.approve", entityId: "ride" }));
  });

  it("requires approval before enabling City Ride", async () => {
    mocks.catalogueFindUnique.mockResolvedValue(rideEntry);
    const response = await postService(req({ key: "ride", action: "enable" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "SERVICE_NOT_APPROVED" });
    expect(mocks.catalogueUpdate).not.toHaveBeenCalled();
  });

  it("enables an approved City Ride service for a controlled pilot and audits it", async () => {
    const approved = { ...rideEntry, approvalStatus: "approved" };
    mocks.catalogueFindUnique.mockResolvedValue(approved);
    mocks.catalogueUpdate.mockResolvedValue({ ...approved, enabled: true, updatedBy: reviewer.name });
    const response = await postService(req({ key: "ride", action: "enable" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      service: { key: "ride", implemented: true, approvalStatus: "approved", enabled: true },
    });
    expect(mocks.catalogueUpdate).toHaveBeenCalledWith({
      where: { key: "ride" },
      data: { enabled: true, updatedBy: reviewer.identifier },
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "catalogue.service.enable", entityId: "ride" }));
  });
});
