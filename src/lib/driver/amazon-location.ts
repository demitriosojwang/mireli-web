import { GeoPlacesClient, SearchTextCommand } from "@aws-sdk/client-geo-places";
import { CalculateRoutesCommand, GeoRoutesClient, type Route } from "@aws-sdk/client-geo-routes";
import { GeoMapsClient, GetTileCommand } from "@aws-sdk/client-geo-maps";
import { DriverError, text } from "./errors";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";

const region = () => process.env.AWS_REGION;
const providerUnavailable = () => new DriverError(502, "MAP_PROVIDER_UNAVAILABLE", "The map service could not respond. Try again or open Google Maps.");
export const amazonLocationConfigured = () => process.env.NODE_ENV === "production" && !isLocalDemoEnabled() &&
  region() === "eu-north-1" && !!process.env.DRIVER_DOCUMENT_BUCKET;

export async function searchDriverDestinations(input: Record<string, unknown>) {
  const query = text(input.query, "Destination", 3, 120);
  const latitude = input.latitude, longitude = input.longitude;
  const bias = typeof latitude === "number" && typeof longitude === "number" &&
    latitude >= -4.8 && latitude <= 5.1 && longitude >= 33.9 && longitude <= 42.0 ? [longitude, latitude] : null;
  const response = await new GeoPlacesClient({ region: region(), maxAttempts: 1 }).send(new SearchTextCommand({
    QueryText: query, MaxResults: 5, Language: "en", IntendedUse: "SingleUse",
    ...(bias ? { BiasPosition: bias } : {}),
    Filter: { ...(!bias ? { BoundingBox: [33.9, -4.8, 42.0, 5.1] } : {}), IncludeCountries: ["KEN"] },
  }), { abortSignal: AbortSignal.timeout(10_000) }).catch(() => { throw providerUnavailable(); });
  return { places: (response.ResultItems ?? []).flatMap(({ PlaceId, Title, Address, Position }) => {
    if (!PlaceId || !Title || Position?.length !== 2 || !Position.every(Number.isFinite)) return [];
    return [{ id: PlaceId, name: Title, detail: Address?.Label ?? "", longitude: Position[0], latitude: Position[1] }];
  }) };
}

type Coordinate = { latitude: number; longitude: number };

export function noFerryFreeRoute() {
  return new DriverError(422, "NO_FERRY_FREE_ROUTE", "No ferry-free route found. Try Google Maps or allow ferries.");
}

function routeUsesFerry(route: Route): boolean {
  return route.Legs?.some(leg => leg.Type === "Ferry" || leg.TravelMode === "Ferry" || !!leg.FerryLegDetails) === true;
}

/**
 * The Dongo Kundu (Mombasa Southern) Bypass is the road-only link between Mombasa
 * Mainland West (Miritini) and the South Coast. Mteza Bridge sits on it, past the
 * Likoni channel, and is used only as a pass-through so the provider cannot fall
 * back to the Likoni ferry for a car route that has a road alternative.
 */
const MTESA_BRIDGE: [number, number] = [39.5795, -4.0743];

/**
 * Middle of the Likoni channel water, as [longitude, latitude], from the Port Reitz
 * creek mouth to the open sea. The channel runs east to west but it bends, so the
 * two shores are read from this line and not from one latitude.
 */
const LIKONI_CHANNEL: [number, number][] = [
  [39.6245, -4.0555], [39.6470, -4.0615], [39.6665, -4.0655],
  [39.6900, -4.0685], [39.7350, -4.0705],
];

/** True when the two flat segments cross, each one given as [longitude, latitude]. */
function segmentsCross([x1, y1]: [number, number], [x2, y2]: [number, number],
  [x3, y3]: [number, number], [x4, y4]: [number, number]) {
  const side = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
    (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const first = side(x3, y3, x4, y4, x1, y1), second = side(x3, y3, x4, y4, x2, y2);
  const third = side(x1, y1, x2, y2, x3, y3), fourth = side(x1, y1, x2, y2, x4, y4);
  return (first > 0) !== (second > 0) && (third > 0) !== (fourth > 0);
}

/**
 * True when the drive has to cross the Likoni channel, so the ferry or the Dongo
 * Kundu bypass is needed. A start and an end on the same shore give false, also for
 * places next to the creek, where one latitude cannot tell the two shores apart.
 */
export function crossesMombasaChannel(origin: Coordinate, destination: Coordinate) {
  const inCoast = (point: Coordinate) => point.latitude > -4.9 && point.latitude < -3.5 &&
    point.longitude > 39.3 && point.longitude < 39.95;
  if (!inCoast(origin) || !inCoast(destination)) return false;
  const from: [number, number] = [origin.longitude, origin.latitude];
  const to: [number, number] = [destination.longitude, destination.latitude];
  return LIKONI_CHANNEL.slice(1).some((point, index) =>
    segmentsCross(from, to, LIKONI_CHANNEL[index], point));
}

/** A ferry leg inside the Likoni/Mtongwe channel, i.e. the one the bypass replaces. */
function routeUsesMombasaFerry(route: Route): boolean {
  return route.Legs?.some(leg => {
    if (leg.Type !== "Ferry" && leg.TravelMode !== "Ferry" && !leg.FerryLegDetails) return false;
    const line = leg.Geometry?.LineString;
    if (!line?.length) return false;
    return line.some(([longitude, latitude]) => latitude > -4.12 && latitude < -4.02 &&
      longitude > 39.60 && longitude < 39.72);
  }) === true;
}

export function normalizeAmazonDriverRoute(routes: Route[], avoidFerries: boolean) {
  // Ferry avoidance is a preference in the provider (best-effort), so a returned
  // route may still contain a ferry. Keep a road route when one exists, otherwise
  // show the ferry route and say so instead of failing the whole preview.
  const ferryFree = routes.find(candidate => !routeUsesFerry(candidate));
  const route = (avoidFerries ? ferryFree : undefined) ?? routes[0];
  if (!route) throw new DriverError(422, "NO_DRIVING_ROUTE", "No driving route was found to that destination.");
  const unavailable = () => new DriverError(422, "NO_DRIVING_ROUTE", "No driving route was found to that destination.");
  const legs = route?.Legs;
  if (!route || !legs?.length) throw unavailable();

  const points: number[][] = [];
  const maneuvers: { instruction: string; distanceMeters: number; durationSeconds: number; beginShapeIndex: number; endShapeIndex: number }[] = [];
  let distanceMeters = 0;
  let durationSeconds = 0;
  for (const leg of legs) {
    const line = leg.Geometry?.LineString;
    const vehicle = leg.VehicleLegDetails;
    const ferry = leg.Type === "Ferry" || leg.TravelMode === "Ferry" || !!leg.FerryLegDetails;
    const summary = ferry ? leg.FerryLegDetails?.Summary?.Overview : vehicle?.Summary?.Overview;
    if (!line || line.length < 2 || line.length > 16_000 ||
        !line.every(point => point.length === 2 && point.every(Number.isFinite)) ||
        summary?.Distance === undefined || !Number.isFinite(summary.Distance) || summary.Distance < 0 ||
        summary.Duration === undefined || !Number.isFinite(summary.Duration) || summary.Duration < 0) {
      throw unavailable();
    }

    const previous = points.at(-1);
    const sharedEndpoint = previous?.[0] === line[0][0] && previous?.[1] === line[0][1];
    const offset = points.length - (sharedEndpoint ? 1 : 0);
    points.push(...(sharedEndpoint ? line.slice(1) : line));
    if (points.length > 16_000) throw unavailable();
    distanceMeters += summary.Distance;
    durationSeconds += summary.Duration;

    const steps = ferry ? [] : vehicle?.TravelSteps ?? [];
    if (!steps.length) {
      maneuvers.push({ instruction: ferry ? "Take the ferry" : "Follow the highlighted route",
        distanceMeters: Math.round(summary.Distance), durationSeconds: Math.round(summary.Duration),
        beginShapeIndex: offset, endShapeIndex: offset + line.length - 1 });
      continue;
    }
    const indexInRoute = (index: number) => offset + Math.max(0, Math.min(line.length - 1, index));
    for (const [index, step] of steps.entries()) {
      const road = step.NextRoad?.RoadName?.[0]?.Value;
      const direction = step.TurnStepDetails?.SteeringDirection?.toLowerCase();
      const instruction = step.Type === "Arrive" && leg === legs.at(-1) ? "Arrive at your destination" :
        step.Type === "Depart" ? "Start driving" : direction === "left" || direction === "right" ?
        `Turn ${direction}` : step.Type === "RoundaboutEnter" ? "Enter the roundabout" : "Continue";
      maneuvers.push({ instruction: `${instruction}${road ? ` onto ${road}` : ""}`.slice(0, 240),
        distanceMeters: Math.round(step.Distance ?? 0), durationSeconds: Math.round(step.Duration ?? 0),
        beginShapeIndex: indexInRoute(step.GeometryOffset ?? 0),
        endShapeIndex: indexInRoute(steps[index + 1]?.GeometryOffset ?? line.length - 1) });
    }
  }
  if (durationSeconds <= 0 || distanceMeters <= 0) throw unavailable();
  const includesFerry = routeUsesFerry(route);
  return { provider: "amazon-location", points, distanceMeters: Math.round(distanceMeters),
    durationSeconds: Math.round(durationSeconds), includesFerry,
    ...(avoidFerries && includesFerry ? { ferryAvoidanceFailed: true } : {}),
    maneuvers: maneuvers.slice(0, 120) };
}

async function requestAmazonRoutes(
  origin: Coordinate, destination: Coordinate, avoidFerries: boolean, viaDongoKundu: boolean,
) {
  const response = await new GeoRoutesClient({ region: region(), maxAttempts: 1 }).send(new CalculateRoutesCommand({
    Origin: [origin.longitude, origin.latitude], Destination: [destination.longitude, destination.latitude],
    TravelMode: "Car", OptimizeRoutingFor: "ShortestRoute", LegGeometryFormat: "Simple", TravelStepType: "TurnByTurn",
    Languages: ["en"], ...(avoidFerries ? { Avoid: { Ferries: true }, MaxAlternatives: viaDongoKundu ? 0 : 2 } : {}),
    ...(viaDongoKundu ? { Waypoints: [{ Position: [...MTESA_BRIDGE], PassThrough: true }] } : {}),
  }), { abortSignal: AbortSignal.timeout(12_000) }).catch(() => { throw providerUnavailable(); });
  return response.Routes ?? [];
}

export async function calculateAmazonDriverRoute(origin: Coordinate, destination: Coordinate, avoidFerries: boolean) {
  // Amazon treats ferry avoidance as a preference and will hand back a ferry route
  // when its fastest search finds one. South Coast trips get the Dongo Kundu
  // bypass as a pass-through, so the road route is calculated instead of the
  // Likoni ferry. If that fails, fall back to the plain ferry preference.
  const viaDongoKundu = avoidFerries && crossesMombasaChannel(origin, destination);
  let routes: Route[];
  try {
    routes = await requestAmazonRoutes(origin, destination, avoidFerries, viaDongoKundu);
  } catch (error) {
    if (!viaDongoKundu) throw error;
    routes = await requestAmazonRoutes(origin, destination, avoidFerries, false);
  }
  if (avoidFerries && routes.length && routes.every(routeUsesFerry) && !viaDongoKundu) {
    // The channel may not be obvious from the endpoints (e.g. a stale fix); retry
    // through the bypass only when the returned ferry really is the Likoni one.
    if (routes.some(routeUsesMombasaFerry)) {
      const bypass = await requestAmazonRoutes(origin, destination, avoidFerries, true).catch(() => null);
      if (bypass?.length) routes = bypass;
    }
  }
  return normalizeAmazonDriverRoute(routes, avoidFerries);
}

export async function satelliteTile(z: string, x: string, y: string): Promise<Response> {
  const zoom = Number(z);
  if (zoom < 0 || zoom > 19 || Number(x) >= 2 ** zoom || Number(y) >= 2 ** zoom) {
    throw new DriverError(404, "TILE_NOT_FOUND", "Map tile not found.");
  }
  const tile = await new GeoMapsClient({ region: region(), maxAttempts: 1 }).send(new GetTileCommand({
    Tileset: "raster.satellite", Z: z, X: x, Y: y,
  }), { abortSignal: AbortSignal.timeout(10_000) }).catch(() => { throw providerUnavailable(); });
  if (!tile.Blob || !/^image\/(jpeg|png|webp)$/.test(tile.ContentType ?? "")) throw providerUnavailable();
  return new Response(Uint8Array.from(tile.Blob), { headers: {
    "Content-Type": tile.ContentType!, "Cache-Control": `private, ${tile.CacheControl?.match(/max-age=\d+/)?.[0] ?? "max-age=0"}`, "X-Content-Type-Options": "nosniff",
  } });
}
