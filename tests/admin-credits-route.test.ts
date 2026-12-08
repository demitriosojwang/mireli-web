import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAdminSession: vi.fn(),
  runOperationalTick: vi.fn(),
  creditFindMany: vi.fn(),
  creditAggregate: vi.fn(),
  creditCount: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    credit: {
      findMany: mocks.creditFindMany,
      aggregate: mocks.creditAggregate,
      count: mocks.creditCount,
    },
  },
}));
vi.mock("@/lib/session", () => ({ getAdminSession: mocks.getAdminSession }));
vi.mock("@/lib/engine", () => ({ runOperationalTick: mocks.runOperationalTick }));

import { GET } from "@/app/api/admin/credits/route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAdminSession.mockResolvedValue({ id: "admin-1", name: "Admin", role: "admin" });
  mocks.runOperationalTick.mockResolvedValue(undefined);
  mocks.creditFindMany.mockResolvedValue([]);
  mocks.creditAggregate.mockResolvedValue({ _sum: { amount: 12345 } });
  mocks.creditCount.mockResolvedValueOnce(237).mockResolvedValueOnce(41).mockResolvedValueOnce(12);
});

describe("admin credits liability", () => {
  it("uses all credit records for totals while limiting only the visible list", async () => {
    const response = await GET();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.liability).toBe(12345);
    expect(payload.counts).toEqual({ active: 237, redeemed: 41, expired: 12 });
    expect(mocks.creditFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 200 }));
    expect(mocks.creditAggregate).toHaveBeenCalledWith(expect.objectContaining({ _sum: { amount: true } }));
    expect(mocks.creditCount).toHaveBeenCalledTimes(3);
  });

  it("does not read or aggregate credits for an unauthenticated caller", async () => {
    mocks.getAdminSession.mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(401);
    expect(mocks.runOperationalTick).not.toHaveBeenCalled();
    expect(mocks.creditFindMany).not.toHaveBeenCalled();
    expect(mocks.creditAggregate).not.toHaveBeenCalled();
    expect(mocks.creditCount).not.toHaveBeenCalled();
  });
});
