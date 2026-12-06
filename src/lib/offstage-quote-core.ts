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

const MOMBASA_COAST_BOUNDS = {
  minLat: -4.6,
  maxLat: -3.0,
  minLng: 39.2,
  maxLng: 40.5,
} as const;

/** Map pins may sit slightly beside a road centerline while still being on route. */
export const OFFSTAGE_ROUTE_CORRIDOR_METERS = 500;

export function isMombasaCoastLocation(location: GeoLocation): boolean {
  return isValidGeoLocation(location) &&
    location.latitude >= MOMBASA_COAST_BOUNDS.minLat && location.latitude <= MOMBASA_COAST_BOUNDS.maxLat &&
    location.longitude >= MOMBASA_COAST_BOUNDS.minLng && location.longitude <= MOMBASA_COAST_BOUNDS.maxLng;
}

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
