import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  entryFindUnique: vi.fn(),
  requestCreate: vi.fn(),
  requestFindUnique: vi.fn(),
  requestFindMany: vi.fn(),
  requestUpdate: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    serviceCatalogueEntry: { findUnique: mocks.entryFindUnique },
    serviceRequest: {
      create: mocks.requestCreate,
      findUnique: mocks.requestFindUnique,
      findMany: mocks.requestFindMany,
      update: mocks.requestUpdate,
    },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

import { DriverError } from "@/lib/driver/errors";
import {
  acceptServiceRequest,
  createServiceRequest,
  quoteServiceRequest,
} from "@/lib/bespoke/requests";

const openEntry = { key: "events", enabled: true, approvalStatus: "approved" };

const pendingRow = {
  id: "req-1",
  reference: "SR-ABCD",
  service: "events",
  passengerId: "p-1",
  contactName: "Test Passenger",
  contactPhone: "254712345678",
  contactEmail: null,
  detailsJson: JSON.stringify({ group: 30, date: "2027-01-10" }),
  status: "submitted",
  quotedMinor: null,
  quoteNote: null,
  quotedBy: null,
  quotedAt: null,
  acceptedAt: null,
  customerNote: null,
  paymentStatus: "unpaid",
  paymentReference: null,
  paidAt: null,
  createdAt: new Date("2026-12-31T10:00:00Z"),
  updatedAt: new Date("2026-12-31T10:00:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.entryFindUnique.mockResolvedValue(openEntry);
  mocks.requestCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...pendingRow, ...data,
  }));
  mocks.requestFindUnique.mockResolvedValue(pendingRow);
  mocks.requestUpdate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    ...pendingRow, ...data,
  }));
  mocks.audit.mockResolvedValue(undefined);
});

describe("bespoke service requests", () => {
  it("creates a request for a built, approved and enabled service", async () => {
    const req = await createServiceRequest({
      service: "events",
      passengerId: "p-1",
      contactName: "Test Passenger",
      contactPhone: "254712345678",
      details: { group: 30, date: "2027-01-10" },
    });
    expect(req).toMatchObject({ service: "events", status: "submitted", reference: expect.stringMatching(/^SR-/) });
    expect(req.details).toEqual({ group: 30, date: "2027-01-10" });
  });

  it("refuses a service that is not open yet and an unknown service", async () => {
    mocks.entryFindUnique.mockResolvedValue({ key: "events", enabled: false, approvalStatus: "approved" });
    await expect(createServiceRequest({
      service: "events", passengerId: "p-1", contactName: "A B", contactPhone: "254712345678",
    })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });

    await expect(createServiceRequest({
      service: "shuttle", passengerId: "p-1", contactName: "A B", contactPhone: "254712345678",
    })).rejects.toMatchObject({ code: "INVALID_SERVICE" });
  });

  it("quotes a submitted request and only a submitted request", async () => {
    const quoted = await quoteServiceRequest({
      id: "req-1", quotedMinor: 150_000, quoteNote: "30 seats", actor: { id: "a1", name: "Admin" },
    });
    expect(quoted).toMatchObject({ status: "quoted", quotedMinor: 150_000, quotedBy: "Admin" });

    mocks.requestFindUnique.mockResolvedValue({ ...pendingRow, status: "quoted" });
    await expect(quoteServiceRequest({
      id: "req-1", quotedMinor: 100_000, actor: { id: "a1", name: "Admin" },
    })).rejects.toMatchObject({ code: "REQUEST_NOT_OPEN" });
  });

  it("rejects a quote that is not a positive whole-shilling amount", async () => {
    await expect(quoteServiceRequest({
      id: "req-1", quotedMinor: 0, actor: { id: "a1", name: "Admin" },
    })).rejects.toMatchObject({ code: "INVALID_QUOTE" });
    await expect(quoteServiceRequest({
      id: "req-1", quotedMinor: 12.5, actor: { id: "a1", name: "Admin" },
    })).rejects.toMatchObject({ code: "INVALID_QUOTE" });
  });

  it("lets the owning passenger accept a quoted request and nobody else", async () => {
    mocks.requestFindUnique.mockResolvedValue({ ...pendingRow, status: "quoted", quotedMinor: 150_000 });
    const accepted = await acceptServiceRequest({ id: "req-1", passengerId: "p-1" });
    expect(accepted.status).toBe("accepted");

    await expect(acceptServiceRequest({ id: "req-1", passengerId: "p-2" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses to accept a request that has not been quoted", async () => {
    await expect(acceptServiceRequest({ id: "req-1", passengerId: "p-1" }))
      .rejects.toBeInstanceOf(DriverError);
  });
});
