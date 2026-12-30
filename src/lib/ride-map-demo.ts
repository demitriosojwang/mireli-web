/**
 * Local preview only: a small Kenyan place list and a road-distance estimate
 * so the passenger booking flow can be exercised without Amazon Location
 * credentials. Never used in production — the API route only reaches this
 * when MIRELI_DEMO_MODE is on and Amazon Location is not configured.
 */

export type DemoCoordinate = { latitude: number; longitude: number };

export type DemoPlace = {
  id: string;
  name: string;
  detail: string;
  latitude: number;
  longitude: number;
};

export const DEMO_KENYA_PLACES: readonly DemoPlace[] = [
  // Coast
  { id: "demo-miritini", name: "Miritini SGR Terminus", detail: "Mombasa Terminus, Miritini", latitude: -4.009, longitude: 39.601 },
  { id: "demo-cbd", name: "Mombasa CBD", detail: "Moi Avenue, Mombasa", latitude: -4.0547, longitude: 39.6636 },
  { id: "demo-nyali", name: "Nyali Centre", detail: "Malindi Road, Nyali", latitude: -4.0333, longitude: 39.7051 },
  { id: "demo-airport", name: "Moi International Airport", detail: "Mombasa Airport", latitude: -4.0348, longitude: 39.5944 },
  { id: "demo-bamburi", name: "Bamburi", detail: "Malindi Road, Bamburi", latitude: -3.9894, longitude: 39.7442 },
  { id: "demo-mtwapa", name: "Mtwapa", detail: "Mtwapa, Kilifi", latitude: -3.9447, longitude: 39.7442 },
  { id: "demo-likoni", name: "Likoni Ferry", detail: "Likoni, Mombasa", latitude: -4.0833, longitude: 39.6667 },
  { id: "demo-diani", name: "Diani Beach", detail: "Diani, Kwale", latitude: -4.28, longitude: 39.57 },
  // Nairobi and Central
  { id: "demo-nairobi-cbd", name: "Nairobi CBD", detail: "Kenyatta Avenue, Nairobi", latitude: -1.2864, longitude: 36.8172 },
  { id: "demo-jkia", name: "Jomo Kenyatta International Airport", detail: "Embakasi, Nairobi", latitude: -1.3192, longitude: 36.9278 },
  { id: "demo-westlands", name: "Westlands", detail: "Waiyaki Way, Nairobi", latitude: -1.2673, longitude: 36.8065 },
  { id: "demo-thika", name: "Thika", detail: "Thika Town, Kiambu", latitude: -1.0333, longitude: 37.0693 },
  { id: "demo-nyeri", name: "Nyeri Town", detail: "Nyeri", latitude: -0.4201, longitude: 36.9476 },
  // Rift Valley and Western
  { id: "demo-nakuru", name: "Nakuru CBD", detail: "Kenyatta Avenue, Nakuru", latitude: -0.3031, longitude: 36.08 },
  { id: "demo-eldoret", name: "Eldoret Town", detail: "Uganda Road, Eldoret", latitude: 0.5143, longitude: 35.2698 },
  { id: "demo-kisumu", name: "Kisumu CBD", detail: "Oginga Odinga Street, Kisumu", latitude: -0.0917, longitude: 34.768 },
  { id: "demo-kakamega", name: "Kakamega Town", detail: "Kakamega", latitude: 0.2827, longitude: 34.7519 },
  // Eastern and North Eastern
  { id: "demo-machakos", name: "Machakos Town", detail: "Machakos", latitude: -1.5177, longitude: 37.2634 },
  { id: "demo-meru", name: "Meru Town", detail: "Meru", latitude: 0.047, longitude: 37.6496 },
  { id: "demo-garissa", name: "Garissa Town", detail: "Garissa", latitude: -0.4536, longitude: 39.6461 },
];

/** Preview road distances are estimated as a straight line plus local detours. */
const DEMO_ROAD_FACTOR = 1.35;

function haversineMeters(origin: DemoCoordinate, destination: DemoCoordinate) {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(destination.latitude - origin.latitude);
  const dLng = toRad(destination.longitude - origin.longitude);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(origin.latitude)) * Math.cos(toRad(destination.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}

export function demoPlaceSearch(query: string, limit = 6): DemoPlace[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  return DEMO_KENYA_PLACES
    .filter((place) => {
      const haystack = `${place.name} ${place.detail}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    })
    .slice(0, limit);
}

export function demoRoadRoute(origin: DemoCoordinate, destination: DemoCoordinate) {
  const straight = haversineMeters(origin, destination);
  const distanceMeters = Math.round((straight * DEMO_ROAD_FACTOR) / 100) * 100;
  const durationSeconds = Math.max(60, Math.round(distanceMeters / 7));
  return {
    points: [
      [origin.longitude, origin.latitude],
      [destination.longitude, destination.latitude],
    ] as [number, number][],
    distanceMeters,
    durationSeconds,
  };
}
