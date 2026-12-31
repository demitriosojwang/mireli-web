import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    serviceCatalogueEntry: {
      findMany: mocks.findMany,
      findUnique: mocks.findUnique,
      update: mocks.update,
    },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { DriverError } from "@/lib/driver/errors";
import { listServiceCatalogue, setServiceCatalogueState } from "@/lib/city-rides/service";

const actor = { id: "admin-1", name: "Admin" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    key: "reserve",
    name: "Mireli Reserve",
    description: "Scheduled private rides",
    rolloutPhase: 2,
    approvalStatus: "draft",
    enabled: false,
    regionsJson: "[]",
    ...data,
  }));
});

describe("service catalogue administration truthfulness", () => {
  it("blocks approving and enabling services that are not built yet", async () => {
    mocks.findUnique.mockResolvedValue({
      key: "shuttle", name: "Mireli Shuttle", description: "Scheduled shared routes", rolloutPhase: 3,
      approvalStatus: "draft", enabled: false, regionsJson: "[]",
    });

    await expect(setServiceCatalogueState({ key: "shuttle", action: "approve", actor }))
      .rejects.toMatchObject({ status: 409, code: "SERVICE_NOT_IMPLEMENTED" });
    await expect(setServiceCatalogueState({ key: "shuttle", action: "enable", actor }))
      .rejects.toMatchObject({ status: 409, code: "SERVICE_NOT_IMPLEMENTED" });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("requires approval before enabling a built service and records the actor", async () => {
    mocks.findUnique.mockResolvedValueOnce({
      key: "ride", name: "Mireli Ride", description: "City rides", rolloutPhase: 2,
      approvalStatus: "draft", enabled: false, regionsJson: "[]",
    });
    await expect(setServiceCatalogueState({ key: "ride", action: "enable", actor }))
      .rejects.toMatchObject({ status: 409, code: "SERVICE_NOT_APPROVED" });
    expect(mocks.update).not.toHaveBeenCalled();

    mocks.findUnique.mockResolvedValueOnce({
      key: "ride", name: "Mireli Ride", description: "City rides", rolloutPhase: 2,
      approvalStatus: "draft", enabled: false, regionsJson: "[]",
    });
    mocks.update.mockResolvedValueOnce({
      key: "ride", name: "Mireli Ride", description: "City rides", rolloutPhase: 2,
      approvalStatus: "approved", enabled: false, regionsJson: "[]",
    });
    const approved = await setServiceCatalogueState({ key: "ride", action: "approve", actor });
    expect(approved).toMatchObject({ key: "ride", approvalStatus: "approved", implemented: true });
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: "ride" },
      data: expect.objectContaining({ approvalStatus: "approved", updatedBy: "Admin" }),
    }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "catalogue.service.approve",
      actorId: "admin-1",
      entityId: "ride",
    }));
  });

  it("never reports an unbuilt service as enabled/approved when the row is missing", async () => {
    mocks.findMany.mockResolvedValue([]);
    const rows = await listServiceCatalogue();
    const shuttle = rows.find((row) => row.key === "shuttle");
    expect(shuttle).toMatchObject({ implemented: false, enabled: false, approvalStatus: "draft" });
    expect(rows.find((row) => row.key === "ride")).toMatchObject({ implemented: true, enabled: false, approvalStatus: "draft" });
    expect(rows.find((row) => row.key === "reserve")).toMatchObject({ implemented: true, enabled: false, approvalStatus: "draft" });
  });

  it("uses DriverError for unknown services", async () => {
    await expect(setServiceCatalogueState({ key: "teleport", action: "approve", actor }))
      .rejects.toBeInstanceOf(DriverError);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });
});
