type Point = { latitude: number; longitude: number };

// Direction-specific points on the road deck of Mteza Bridge, OSM ways 926414454 and 1330458243.
const northbound = { latitude: -4.0734347, longitude: 39.5763768 };
const southbound = { latitude: -4.0734986, longitude: 39.5770146 };

const northBank = ({ latitude, longitude }: Point) =>
  latitude >= -4.067 && latitude <= -3.87 && longitude >= 39.53 && longitude <= 39.8;
const southBank = ({ latitude, longitude }: Point) =>
  latitude >= -4.45 && latitude <= -4.08 && longitude >= 39.43 && longitude <= 39.73;

export function dongoKunduWaypoint(origin: Point, destination: Point, avoidFerries: boolean): Point | undefined {
  if (!avoidFerries) return undefined;
  if (southBank(origin) && northBank(destination)) return northbound;
  if (northBank(origin) && southBank(destination)) return southbound;
  return undefined;
}
