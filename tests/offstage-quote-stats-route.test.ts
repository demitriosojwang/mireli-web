import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getAdminSession: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db: { $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/session", () => ({ getAdminSession: mocks.getAdminSession }));

import { GET } from "@/app/api/admin/offstage-quotes/route";

const request = (days?: string) => new NextRequest(
  `https://mireli.test/api/admin/offstage-quotes${days ? `?days=${days}` : ""}`,
);

/** `$queryRaw` runs in a fixed order inside Promise.all. */
function respondWith(rows: unknown[][]) {
  let call = 0;
  mocks.queryRaw.mockImplementation(async () => rows[call++] ?? [{ count: 0 }]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getAdminSession.mockResolvedValue({ id: "admin-1", name: "Admin", identifier: "admin@mireli.test" });
});

describe("admin offstage quote funnel route", () => {
  it("requires an admin session", async () => {
    mocks.getAdminSession.mockResolvedValue(null);

    const response = await GET(request("7"));

    expect(response.status).toBe(401);
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it("reports failures by code, degrades and conversions for the window", async () => {
    respondWith([
      [{ count: 30 }], // ok
      [{ count: 10 }], // failed
      [{ count: 3 }], // degraded
      [{ count: 15 }], // conversions
      [{ count: 2 }], // degraded conversions
      [
        { code: "QUOTE_UNAVAILABLE", count: 6 },
        { code: "ADDRESS_NOT_FOUND", count: 4 },
      ],
      [
        {
          code: "QUOTE_UNAVAILABLE",
          mode: "pin",
          stageId: "stage-1",
          tripId: "trip-1",
          createdAt: new Date("2026-12-06T09:00:00.000Z"),
        },
        { code: null, mode: "weird", stageId: null, tripId: null, createdAt: new Date("2026-12-06T08:00:00.000Z") },
      ],
    ]);

    const response = await GET(request("7"));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.quotes).toMatchObject({ attempted: 40, ok: 30, failed: 10, degraded: 3, failureShare: 0.25 });
    expect(body.failuresByCode[0]).toEqual({ code: "QUOTE_UNAVAILABLE", count: 6, share: 0.6 });
    expect(body.conversions).toMatchObject({ bookings: 15, degradedBookings: 2, conversionShare: 0.5 });
    expect(body.recentFailures).toEqual([
      { code: "QUOTE_UNAVAILABLE", mode: "pin", stageId: "stage-1", tripId: "trip-1", createdAt: "2026-12-06T09:00:00.000Z" },
      { code: "UNKNOWN", mode: null, stageId: null, tripId: null, createdAt: "2026-12-06T08:00:00.000Z" },
    ]);
  });

  it("falls back to the default window for an unsupported day count", async () => {
    respondWith([[{ count: 0 }]]);

    const body = await (await GET(request("365"))).json();

    expect(body.windowDays).toBe(7);
  });

  it("accepts the supported windows", async () => {
    respondWith([[{ count: 1 }]]);

    const body = await (await GET(request("30"))).json();

    expect(body.windowDays).toBe(30);
  });
});
