import {describe,expect,it,vi} from "vitest";

const sent: Record<string, unknown>[] = [];
let routes: unknown[] = [];

vi.mock("@aws-sdk/client-geo-routes", () => {
  class CalculateRoutesCommand {
    input: Record<string, unknown>;
    constructor(input: Record<string, unknown>) { this.input = input; }
  }
  class GeoRoutesClient {
    async send(command: CalculateRoutesCommand) {
      sent.push(command.input);
      return { Routes: routes };
    }
  }
  return { CalculateRoutesCommand, GeoRoutesClient };
});
vi.mock("@aws-sdk/client-geo-places", () => ({GeoPlacesClient: class {}, SearchTextCommand: class {}}));
vi.mock("@aws-sdk/client-geo-maps", () => ({GeoMapsClient: class {}, GetTileCommand: class {}}));

import { calculateAmazonDriverRoute } from "@/lib/driver/amazon-location";

function roadRoute(from: number[], to: number[]) {
  return { Legs: [{
    Type: "Vehicle", TravelMode: "Car", Geometry: { LineString: [from, to] },
    VehicleLegDetails: { Summary: { Overview: { Distance: 24000, Duration: 1800 } }, TravelSteps: [] },
  }] };
}

const likoni = { latitude: -4.0795, longitude: 39.6652 };
const miritini = { latitude: -4.0214, longitude: 39.5802 };
const nyali = { latitude: -4.0169, longitude: 39.7167 };
const bamburi = { latitude: -3.9939, longitude: 39.7231 };

describe("Dongo Kundu routing request", () => {
  it("passes the Mteza Bridge waypoint for a South Coast to Miritini drive", async () => {
    sent.length = 0;
    routes = [roadRoute([likoni.longitude, likoni.latitude], [miritini.longitude, miritini.latitude])];
    const result = await calculateAmazonDriverRoute(likoni, miritini, true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      Origin: [39.6652, -4.0795],
      Destination: [39.5802, -4.0214],
      Avoid: { Ferries: true },
      Waypoints: [{ Position: [39.5795, -4.0743], PassThrough: true }],
    });
    expect(result).toMatchObject({provider: "amazon-location", includesFerry: false});
  });

  it("does not detour a Diani to Miritini drive through the bypass", async () => {
    sent.length = 0;
    const diani = { latitude: -4.29, longitude: 39.57 };
    routes = [roadRoute([diani.longitude, diani.latitude], [miritini.longitude, miritini.latitude])];
    const result = await calculateAmazonDriverRoute(diani, miritini, true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("Waypoints");
    expect(result.includesFerry).toBe(false);
  });

  it("does not detour a north-mainland drive through the bypass", async () => {
    sent.length = 0;
    routes = [roadRoute([nyali.longitude, nyali.latitude], [bamburi.longitude, bamburi.latitude])];
    const result = await calculateAmazonDriverRoute(nyali, bamburi, true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty("Waypoints");
    expect(result.includesFerry).toBe(false);
  });
});
