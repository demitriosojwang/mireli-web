/**
 * Kenya service bounds.
 *
 * Mireli is open countrywide: passengers can book from anywhere in Kenya and
 * drivers anywhere in Kenya can onboard and work. The box is intentionally a
 * little wider than the border so border towns (Busia, Namanga, Mandera,
 * Kiunga) are not rejected by rounding.
 */
export const KENYA_BOUNDS = {
  minLatitude: -4.9,
  maxLatitude: 5.2,
  minLongitude: 33.85,
  maxLongitude: 42.0,
} as const;

/** Map-search bias point when the passenger's position is unknown (central Kenya). */
export const KENYA_MAP_CENTRE = { latitude: 0.35, longitude: 37.9 } as const;

export type KenyaCoordinate = { latitude: number; longitude: number };

export function isKenyaCoordinate(latitude: unknown, longitude: unknown): latitude is number {
  return (
    typeof latitude === "number" && Number.isFinite(latitude) &&
    latitude >= KENYA_BOUNDS.minLatitude && latitude <= KENYA_BOUNDS.maxLatitude &&
    typeof longitude === "number" && Number.isFinite(longitude) &&
    longitude >= KENYA_BOUNDS.minLongitude && longitude <= KENYA_BOUNDS.maxLongitude
  );
}

export function isKenyaLocation(value: unknown): value is KenyaCoordinate {
  if (!value || typeof value !== "object" || !("latitude" in value) || !("longitude" in value)) return false;
  return isKenyaCoordinate(value.latitude, value.longitude);
}
