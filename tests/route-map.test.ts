import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { routeStage: { findMany: mocks.findMany } } }));

import { GET } from "@/app/api/route-map/route";

it("keeps published SGR stages discoverable without disclosing withheld map pins", async () => {
  const north = { id: "north", name: "Mombasa Terminus · North Coast", charterPrice: 0 };
  const south = { id: "south", name: "Mombasa Terminus · South Coast", charterPrice: 0 };
  mocks.findMany.mockResolvedValue([
    { id: "cmwiyyu6f000llicy0i9txsow", name: "Fisheries", lat: -4.05529, lng: 39.68247, order: 2, fare: 430, homeSurcharge: 0, route: north },
    { id: "diani", name: "Diani Naivas", lat: -4.279, lng: 39.58, order: 1, fare: 450, homeSurcharge: 0, route: south },
  ]);

  const response = await GET();
  const catalogue = await response.json();

  expect(response.status).toBe(200);
  expect(catalogue.stops).toEqual([
    expect.objectContaining({ id: "diani", routeId: south.id, name: "Diani Naivas", lat: -4.279, lng: 39.58 }),
  ]);
  expect(catalogue.unmappedStops).toEqual([
    { id: "cmwiyyu6f000llicy0i9txsow", name: "Fisheries", order: 2, fare: 430, homeSurcharge: 0, routeId: north.id, routeName: north.name, route: north },
  ]);
});
