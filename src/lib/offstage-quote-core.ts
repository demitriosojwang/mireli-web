import { isKenyaCoordinate } from "@/lib/kenya";

export type OffstageStage = {
  id: string;
  routeId: string;
  name: string;
  order: number;
  lat: number;
  lng: number;
  fare: number;
  homeSurcharge: number;
};

export type GeoLocation = { latitude: number; longitude: number };

/** Map pins may sit slightly beside a road centerline while still being on route. */
export const OFFSTAGE_ROUTE_CORRIDOR_METERS = 500;

/**
 * Shared-hail boundaries. Beyond the maximum the detour stops making sense for
 * a pooled seat (and the driver can no longer keep the SGR timetable); beyond
 * the long-detour line we quote, but warn the passenger.
 */
export const OFFSTAGE_MAX_ROAD_DISTANCE_METERS = 20_000;
export const OFFSTAGE_LONG_DETOUR_METERS = 8_000;

/** Service-area gate for SGR address hails — anywhere in Kenya, because feeder
 *  routes are anchored at both Mombasa Terminus and Nairobi Terminus. The
 *  historical name is kept so existing callers and tests keep working. */
export function isKenyaServiceLocation(location: GeoLocation): boolean {
  return isValidGeoLocation(location) && isKenyaCoordinate(location.latitude, location.longitude);
}

/** @deprecated Use {@link isKenyaServiceLocation}. */
export const isMombasaCoastLocation = isKenyaServiceLocation;

/** Validate coordinate shape without restricting a charter destination to one city. */
export function isValidGeoLocation(location: GeoLocation): boolean {
  return Number.isFinite(location.latitude) && Number.isFinite(location.longitude) &&
    location.latitude >= -90 && location.latitude <= 90 &&
    location.longitude >= -180 && location.longitude <= 180;
}

function isQuotableOffstageStage(
  stage: Pick<OffstageStage, "name" | "order" | "lat" | "lng" | "fare">,
): boolean {
  return stage.order > 0 && stage.name.trim().length > 0 &&
    Number.isSafeInteger(stage.fare) && stage.fare > 0 &&
    isMombasaCoastLocation({ latitude: stage.lat, longitude: stage.lng });
}

export function hasCompleteOffstageStageLocations(
  stages: Array<Pick<OffstageStage, "name" | "order" | "lat" | "lng" | "fare">>,
): boolean {
  const customerStages = stages.filter((stage) => stage.order > 0);
  return customerStages.length > 0 && customerStages.every((stage) => isQuotableOffstageStage(stage));
}

/**
 * A route can quote a desired location as long as one customer stage has a
 * usable map position and fare; unmapped stops are simply not quote candidates.
 */
export function hasQuotableOffstageStages(
  stages: Array<Pick<OffstageStage, "name" | "order" | "lat" | "lng" | "fare">>,
): boolean {
  return stages.some((stage) => isQuotableOffstageStage(stage));
}

function haversineMeters(stage: Pick<OffstageStage, "lat" | "lng">, location: GeoLocation): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(location.latitude - stage.lat);
  const dLng = radians(location.longitude - stage.lng);
  const startLat = radians(stage.lat);
  const endLat = radians(location.latitude);
  const haversine = Math.sin(dLat / 2) ** 2 + Math.cos(startLat) * Math.cos(endLat) * Math.sin(dLng / 2) ** 2;
  const bounded = Math.min(1, Math.max(0, haversine));
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(bounded), Math.sqrt(1 - bounded));
}

/** Distance rounded to a readable kilometre figure, e.g. 2.4. */
export function distanceKm(distanceMeters: number): string {
  return (Math.max(0, distanceMeters) / 1000).toFixed(1);
}

/**
 * How far along the route (in metres from its start) the closest point to a
 * location sits. Used to compare stops and pins by route position instead of
 * straight-line distance, so a stage across a creek is not treated as nearer
 * than one the cab actually passes first.
 */
export function routeOffsetMeters(
  location: GeoLocation,
  route: readonly (readonly [number, number])[],
): number | null {
  if (!isValidGeoLocation(location) || route.length < 2 || route.length > 16_000) return null;
  if (!route.every(([longitude, latitude]) =>
    Number.isFinite(longitude) && Number.isFinite(latitude) &&
    longitude >= -180 && longitude <= 180 && latitude >= -90 && latitude <= 90)) {
    return null;
  }

  const earthRadius = 6_371_000;
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const longitudeScale = Math.cos(radians(location.latitude));
  const project = (longitude: number, latitude: number) => ({
    x: earthRadius * radians(longitude) * longitudeScale,
    y: earthRadius * radians(latitude),
  });
  const pin = project(location.longitude, location.latitude);
  let travelled = 0;
  let closest = Number.POSITIVE_INFINITY;
  let offset = 0;

  for (let index = 1; index < route.length; index += 1) {
    const start = project(route[index - 1][0], route[index - 1][1]);
    const end = project(route[index][0], route[index][1]);
    const segmentX = end.x - start.x;
    const segmentY = end.y - start.y;
    const segmentLength = Math.hypot(segmentX, segmentY);
    if (!Number.isFinite(segmentLength)) return null;
    const projection = segmentLength === 0
      ? 0
      : Math.max(0, Math.min(1, ((pin.x - start.x) * segmentX + (pin.y - start.y) * segmentY) / (segmentLength * segmentLength)));
    const deltaX = pin.x - (start.x + projection * segmentX);
    const deltaY = pin.y - (start.y + projection * segmentY);
    const distance = Math.hypot(deltaX, deltaY);
    if (distance < closest) {
      closest = distance;
      offset = travelled + projection * segmentLength;
    }
    travelled += segmentLength;
  }

  return closest === Number.POSITIVE_INFINITY ? null : offset;
}

/**
 * The stage a shared hail is priced from: the stop nearest the pin *along the
 * selected route*, not the nearest straight line. Falls back to straight-line
 * proximity when the route geometry is unusable.
 */
export function nearestStageAlongRoute(
  stages: OffstageStage[],
  location: GeoLocation,
  route: readonly (readonly [number, number])[],
): OffstageStage | null {
  const configured = stages.filter((stage) => isQuotableOffstageStage(stage));
  if (configured.length === 0) return null;
  const pinOffset = routeOffsetMeters(location, route);
  if (pinOffset === null) return nearestConfiguredStage(configured, location);

  let best: { stage: OffstageStage; gap: number; straight: number } | null = null;
  for (const stage of configured) {
    const stageOffset = routeOffsetMeters({ latitude: stage.lat, longitude: stage.lng }, route);
    if (stageOffset === null) continue;
    const gap = Math.abs(stageOffset - pinOffset);
    const straight = haversineMeters(stage, location);
    if (!best || gap < best.gap - 1 || (Math.abs(gap - best.gap) <= 1 && straight < best.straight)) {
      best = { stage, gap, straight };
    }
  }
  return best?.stage ?? nearestConfiguredStage(configured, location);
}

/**
 * Used when the paid road-distance call times out: the trip still goes ahead
 * at the approved stage fare, without a distance surcharge. The passenger and
 * the driver both need to know why the amount has no mileage component.
 */
export const OFFSTAGE_FALLBACK_NOTE =
  "We couldn't confirm the road distance in time, so this trip is priced at the approved SGR stage fare with no distance surcharge. Your driver still goes to the address you confirmed.";

/** Warnings shown with a quote; an empty list means the detour is ordinary. */
export function offstageDistanceWarnings(distanceMeters: number): string[] {
  if (!Number.isSafeInteger(distanceMeters) || distanceMeters <= 0) return [];
  if (distanceMeters > OFFSTAGE_MAX_ROAD_DISTANCE_METERS) {
    return [`That address is ${distanceKm(distanceMeters)} km from the nearest SGR stage. Shared hail stops at ${distanceKm(OFFSTAGE_MAX_ROAD_DISTANCE_METERS)} km — choose a point closer to the route.`];
  }
  if (distanceMeters > OFFSTAGE_LONG_DETOUR_METERS) {
    return [`Long detour: ${distanceKm(distanceMeters)} km from the nearest SGR stage. The driver still has to reach the train, so expect a short wait or a call before pickup.`];
  }
  return [];
}

/**
 * Charter detours have no shared-hail cap or route corridor: the passenger has
 * bought the whole vehicle. Only the timetable warning still applies.
 */
export function charterDistanceWarnings(distanceMeters: number): string[] {
  if (!Number.isSafeInteger(distanceMeters) || distanceMeters <= OFFSTAGE_LONG_DETOUR_METERS) return [];
  return [`Long detour: ${distanceKm(distanceMeters)} km from the nearest SGR stage. The driver still has to reach the train, so expect a short wait or a call before pickup.`];
}

/** Shortest distance from a coastal point to a route line, in meters. */
export function distanceToRouteMeters(
  location: GeoLocation,
  route: readonly (readonly [number, number])[],
): number {
  if (!isMombasaCoastLocation(location) || route.length < 2 || route.length > 16_000) return Number.POSITIVE_INFINITY;
  if (!route.every(([longitude, latitude]) =>
    Number.isFinite(longitude) && Number.isFinite(latitude) &&
    longitude >= -180 && longitude <= 180 && latitude >= -90 && latitude <= 90)) {
    return Number.POSITIVE_INFINITY;
  }

  const earthRadius = 6_371_000;
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const longitudeScale = Math.cos(radians(location.latitude));
  const project = (longitude: number, latitude: number) => ({
    x: earthRadius * radians(longitude) * longitudeScale,
    y: earthRadius * radians(latitude),
  });
  const pin = project(location.longitude, location.latitude);
  let minimum = Number.POSITIVE_INFINITY;

  for (let index = 1; index < route.length; index += 1) {
    const start = project(route[index - 1][0], route[index - 1][1]);
    const end = project(route[index][0], route[index][1]);
    const segmentX = end.x - start.x;
    const segmentY = end.y - start.y;
    const segmentLengthSquared = segmentX * segmentX + segmentY * segmentY;
    const projection = segmentLengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((pin.x - start.x) * segmentX + (pin.y - start.y) * segmentY) / segmentLengthSquared));
    const deltaX = pin.x - (start.x + projection * segmentX);
    const deltaY = pin.y - (start.y + projection * segmentY);
    minimum = Math.min(minimum, Math.hypot(deltaX, deltaY));
  }

  return minimum;
}

export function isOnOffstageRoute(location: GeoLocation, route: readonly (readonly [number, number])[]): boolean {
  return distanceToRouteMeters(location, route) <= OFFSTAGE_ROUTE_CORRIDOR_METERS;
}

/** Match any valid destination pin to a configured route stage for its fare. */
export function nearestConfiguredStage(stages: OffstageStage[], location: GeoLocation): OffstageStage | null {
  if (!isValidGeoLocation(location)) return null;
  const configuredStages = stages.filter((stage) => stage.order > 0 && stage.name.trim().length > 0 &&
    Number.isSafeInteger(stage.fare) && stage.fare > 0 &&
    isMombasaCoastLocation({ latitude: stage.lat, longitude: stage.lng }));
  if (configuredStages.length === 0) return null;
  return configuredStages.reduce((nearest, candidate) =>
    haversineMeters(candidate, location) < haversineMeters(nearest, location) ? candidate : nearest,
  );
}

/** Select the nearest in-area stage for shared offstage road-distance quotes. */
export function nearestOffstageStage(stages: OffstageStage[], location: GeoLocation): OffstageStage | null {
  if (!isMombasaCoastLocation(location)) return null;
  return nearestConfiguredStage(stages, location);
}
