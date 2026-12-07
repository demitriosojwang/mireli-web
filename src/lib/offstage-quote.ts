import "server-only";

import { GeoPlacesClient, SearchTextCommand } from "@aws-sdk/client-geo-places";
import { CalculateRoutesCommand, GeoRoutesClient } from "@aws-sdk/client-geo-routes";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import {
  distanceToRouteMeters,
  distanceKm,
  hasQuotableOffstageStages,
  isMombasaCoastLocation,
  nearestOffstageStage,
  nearestConfiguredStage,
  nearestStageAlongRoute,
  OFFSTAGE_FALLBACK_NOTE,
  OFFSTAGE_LONG_DETOUR_METERS,
  OFFSTAGE_MAX_ROAD_DISTANCE_METERS,
  OFFSTAGE_ROUTE_CORRIDOR_METERS,
  charterDistanceWarnings,
  isValidGeoLocation,
  offstageDistanceWarnings,
} from "@/lib/offstage-quote-core";
import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";
import type { GeoLocation, OffstageStage } from "@/lib/offstage-quote-core";

const LOCATION_REGION = "eu-north-1";
export { hasCompleteOffstageStageLocations } from "@/lib/offstage-quote-core";
export type { OffstageStage } from "@/lib/offstage-quote-core";

export type OffstageQuoteErrorCode =
  | "OFFSTAGE_NOT_ENABLED"
  | "ADDRESS_NOT_FOUND"
  | "LOCATION_OFF_ROUTE"
  | "ADDRESS_TOO_FAR"
  | "NO_DRIVING_ROUTE"
  | "QUOTE_UNAVAILABLE";

export class OffstageQuoteError extends Error {
  constructor(readonly code: OffstageQuoteErrorCode) {
    super(code);
    this.name = "OffstageQuoteError";
  }
}

/** A second address the passenger can confirm instead of the top match. */
export type OffstageAddressSuggestion = { label: string; latitude: number; longitude: number };

export type OffstageQuote = {
  nearestStage: OffstageStage;
  location: GeoLocation;
  /** 0 when the road distance could not be measured (see `degraded`). */
  distanceMeters: number;
  /** True when the distance call timed out and the stage fare alone applies. */
  degraded: boolean;
  resolvedAddress: string | null;
  suggestions: OffstageAddressSuggestion[];
  warnings: string[];
};

/** Off-stage quotes are available only in strict production with the regional Location services. */
export function isOffstageQuoteServiceEnabled(): boolean {
  return process.env.NODE_ENV === "production" && process.env.MIRELI_DEMO_MODE === "false" &&
    process.env.AWS_REGION === LOCATION_REGION && !isLocalDemoEnabled();
}

export function isOffstageQuoteRouteEnabled(routeId: string): boolean {
  return routeId.trim().length > 0 && isOffstageQuoteServiceEnabled();
}

export function findNearestOffstageStage(stages: OffstageStage[], location: { latitude: number; longitude: number }): OffstageStage {
  if (!isMombasaCoastLocation(location)) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");
  const nearest = nearestOffstageStage(stages, location);
  if (!nearest) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  return nearest;
}

/**
 * The terminus-to-stop road geometry is the same for every quote on a trip, so
 * a short-lived in-process cache saves one paid Location call per repeat quote
 * (typing, confirming an address, then checking out).
 */
const JOURNEY_ROUTE_TTL_MS = 10 * 60_000;
const journeyRoutes = new Map<string, { points: [number, number][]; expiresAt: number }>();

async function journeyRoutePoints(
  journeyStage: OffstageStage,
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<[number, number][]> {
  const key = `${direction}:${journeyStage.lat.toFixed(5)},${journeyStage.lng.toFixed(5)}`;
  const cached = journeyRoutes.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.points;

  const fromTerminus: [number, number] = [PASSENGER_TERMINUS.lng, PASSENGER_TERMINUS.lat];
  const toStage: [number, number] = [journeyStage.lng, journeyStage.lat];
  let routePoints: [number, number][];
  try {
    const result = await new GeoRoutesClient({ region: LOCATION_REGION, maxAttempts: 1 }).send(
      new CalculateRoutesCommand({
        Origin: direction === "FROM_TERMINUS" ? fromTerminus : toStage,
        Destination: direction === "FROM_TERMINUS" ? toStage : fromTerminus,
        TravelMode: "Car",
        OptimizeRoutingFor: "FastestRoute",
        LegGeometryFormat: "Simple",
      }),
      { abortSignal: AbortSignal.timeout(12_000) },
    );
    const legs = result.Routes?.[0]?.Legs ?? [];
    routePoints = legs.flatMap((leg) => (leg.Geometry?.LineString ?? []).map((point) => [point[0], point[1]] as [number, number]));
    if (!legs.length || routePoints.length < 2 || routePoints.length > 16_000 ||
        !routePoints.every((point) => point.length === 2 && point.every(Number.isFinite))) {
      throw new OffstageQuoteError("NO_DRIVING_ROUTE");
    }
  } catch (error) {
    if (error instanceof OffstageQuoteError) throw error;
    throw new OffstageQuoteError("QUOTE_UNAVAILABLE");
  }

  if (journeyRoutes.size >= 64) journeyRoutes.clear();
  journeyRoutes.set(key, { points: routePoints, expiresAt: Date.now() + JOURNEY_ROUTE_TTL_MS });
  return routePoints;
}

/** Road distance from the priced stage to the door, avoiding ferries. */
async function stageToDoorDistance(
  nearestStage: OffstageStage,
  location: GeoLocation,
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<number> {
  const stagePosition: [number, number] = [nearestStage.lng, nearestStage.lat];
  const locationPosition: [number, number] = [location.longitude, location.latitude];
  const origin = direction === "FROM_TERMINUS" ? stagePosition : locationPosition;
  const destination = direction === "FROM_TERMINUS" ? locationPosition : stagePosition;

  try {
    const result = await new GeoRoutesClient({ region: LOCATION_REGION, maxAttempts: 1 }).send(
      new CalculateRoutesCommand({
        Origin: origin,
        Destination: destination,
        TravelMode: "Car",
        OptimizeRoutingFor: "ShortestRoute",
        Avoid: { Ferries: true },
        LegAdditionalFeatures: ["Summary"],
      }),
      { abortSignal: AbortSignal.timeout(12_000) },
    );
    const route = result.Routes?.[0];
    const legs = route?.Legs ?? [];
    if (!legs.length || legs.some((leg) => leg.Type === "Ferry" || !!leg.FerryLegDetails)) {
      throw new OffstageQuoteError("NO_DRIVING_ROUTE");
    }
    const distanceMeters = legs.reduce((sum, leg) => {
      const distance = leg.VehicleLegDetails?.Summary?.Overview?.Distance;
      return distance === undefined || !Number.isFinite(distance) || distance < 0 ? Number.NaN : sum + distance;
    }, 0);
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || !Number.isSafeInteger(Math.round(distanceMeters))) {
      throw new OffstageQuoteError("NO_DRIVING_ROUTE");
    }
    return Math.round(distanceMeters);
  } catch (error) {
    if (error instanceof OffstageQuoteError) throw error;
    throw new OffstageQuoteError("QUOTE_UNAVAILABLE");
  }
}

async function requireJourneyStage(
  routeId: string,
  journeyStageId: string,
  stages: OffstageStage[],
): Promise<OffstageStage> {
  if (!isOffstageQuoteRouteEnabled(routeId)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  if (!hasQuotableOffstageStages(stages)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  const journeyStage = stages.find((stage) => stage.id === journeyStageId && stage.order > 0);
  if (!journeyStage) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  return journeyStage;
}

/**
 * Shared hail quotes are priced from the stage nearest the pin *along the
 * route*, so the surcharge measures real extra driving, not straight-line
 * luck. The two Location calls (route geometry, then stage-to-door distance)
 * are cached and reused by the quote endpoint and checkout alike.
 */
async function evaluateResolvedLocation(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<Omit<OffstageQuote, "resolvedAddress" | "suggestions">> {
  const journeyStage = await requireJourneyStage(routeId, journeyStageId, stages);
  if (!isMombasaCoastLocation(location)) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const routePoints = await journeyRoutePoints(journeyStage, direction);
  if (distanceToRouteMeters(location, routePoints) > OFFSTAGE_ROUTE_CORRIDOR_METERS) {
    throw new OffstageQuoteError("LOCATION_OFF_ROUTE");
  }

  const nearestStage = nearestStageAlongRoute(stages.filter((stage) => stage.order > 0), location, routePoints) ??
    findNearestOffstageStage(stages, location);

  // A timeout on the distance call must not cost the passenger the trip: fall
  // back to the approved stage fare with no surcharge and say so plainly.
  let distanceMeters: number;
  let degraded = false;
  try {
    distanceMeters = await stageToDoorDistance(nearestStage, location, direction);
  } catch (error) {
    if (!(error instanceof OffstageQuoteError) || error.code !== "QUOTE_UNAVAILABLE") throw error;
    distanceMeters = 0;
    degraded = true;
  }
  const warnings = degraded ? [OFFSTAGE_FALLBACK_NOTE] : offstageDistanceWarnings(distanceMeters);
  if (distanceMeters > OFFSTAGE_MAX_ROAD_DISTANCE_METERS) {
    throw new OffstageQuoteError("ADDRESS_TOO_FAR");
  }

  return { nearestStage, location, distanceMeters, degraded, warnings };
}

/** Quote a map-selected coordinate after checking it follows the selected trip's route. */
export async function quoteOffstageCoordinate(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<OffstageQuote> {
  return {
    ...(await evaluateResolvedLocation(routeId, journeyStageId, location, stages, direction)),
    resolvedAddress: null,
    suggestions: [],
  };

}

type GeocodedCandidate = { label: string; location: GeoLocation };

async function geocodeCandidates(query: string, stages: OffstageStage[]): Promise<GeocodedCandidate[]> {
  const validStages = stages.filter((stage) => stage.order > 0);
  const centroid = validStages.reduce((result, stage) => ({
    longitude: result.longitude + stage.lng / validStages.length,
    latitude: result.latitude + stage.lat / validStages.length,
  }), { longitude: 0, latitude: 0 });

  try {
    const geocode = await new GeoPlacesClient({ region: LOCATION_REGION, maxAttempts: 1 }).send(
      new SearchTextCommand({
        QueryText: query,
        MaxResults: 5,
        Language: "en",
        IntendedUse: "SingleUse",
        BiasPosition: [centroid.longitude, centroid.latitude],
        Filter: {
          BoundingBox: [39.2, -4.6, 40.5, -3.0],
          IncludeCountries: ["KEN"],
        },
      }),
      { abortSignal: AbortSignal.timeout(10_000) },
    );
    return (geocode.ResultItems ?? []).flatMap((item) => {
      const position = item.Position;
      if (!position || position.length !== 2 || !position.every(Number.isFinite)) return [];
      const location = { longitude: position[0], latitude: position[1] };
      if (!isMombasaCoastLocation(location)) return [];
      const label = [item.Title, item.Address?.Label].filter((part): part is string => !!part && part.trim().length > 0)
        .join(", ").slice(0, 160);
      return [{ label: label || query, location }];
    });
  } catch (error) {
    if (error instanceof OffstageQuoteError) throw error;
    throw new OffstageQuoteError("QUOTE_UNAVAILABLE");
  }
}

/**
 * Geocode, keep only matches that follow the chosen route, then quote the best
 * match and offer the other in-corridor matches as "did you mean" choices.
 */
export async function quoteOffstageAddress(
  routeId: string,
  address: string,
  journeyStageId: string,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<OffstageQuote> {
  const journeyStage = await requireJourneyStage(routeId, journeyStageId, stages);
  const query = address.trim();
  if (query.length < 5 || query.length > 200) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const candidates = await geocodeCandidates(query, stages);
  if (candidates.length === 0) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const routePoints = await journeyRoutePoints(journeyStage, direction);
  const onRoute = candidates.filter((candidate) =>
    distanceToRouteMeters(candidate.location, routePoints) <= OFFSTAGE_ROUTE_CORRIDOR_METERS);
  if (onRoute.length === 0) throw new OffstageQuoteError("LOCATION_OFF_ROUTE");

  const [match, ...alternatives] = onRoute;
  const quote = await evaluateResolvedLocation(routeId, journeyStageId, match.location, stages, direction);
  return {
    ...quote,
    resolvedAddress: match.label,
    suggestions: alternatives.slice(0, 3).map((candidate) => ({
      label: candidate.label,
      latitude: candidate.location.latitude,
      longitude: candidate.location.longitude,
    })),
  };
}

/** Copy used by the API and the passenger UI for a given quote failure. */
export function describeOffstageQuoteError(error: OffstageQuoteError): { message: string; canPinOnRoute: boolean } {
  switch (error.code) {
    case "ADDRESS_NOT_FOUND":
      return {
        message: "We couldn't find that place in the Mombasa service area. Search a nearby landmark, or pin it on the route instead.",
        canPinOnRoute: true,
      };
    case "LOCATION_OFF_ROUTE":
      return {
        message: `That place is more than ${OFFSTAGE_ROUTE_CORRIDOR_METERS} m from this trip's route. Pick a point along the highlighted route, or pin it yourself.`,
        canPinOnRoute: true,
      };
    case "ADDRESS_TOO_FAR":
      return {
        message: `That address is beyond the ${distanceKm(OFFSTAGE_MAX_ROAD_DISTANCE_METERS)} km shared-hail limit from the nearest SGR stage. Choose somewhere closer to the route.`,
        canPinOnRoute: true,
      };
    case "NO_DRIVING_ROUTE":
      return {
        message: "No drivable route reaches that address from the SGR stage. Try another nearby landmark or pin the roadside.",
        canPinOnRoute: true,
      };
    case "OFFSTAGE_NOT_ENABLED":
      return { message: "Desired-location hail is not open on this route yet. Choose the designated SGR stage.", canPinOnRoute: false };
    case "QUOTE_UNAVAILABLE":
      return { message: "We couldn't calculate the distance quote just now. Try again, or pin on the route.", canPinOnRoute: true };
  }
}

/**
 * Charter quotes measure the same stage-to-door road distance as a shared hail,
 * but a charter buys the whole vehicle: it is not tied to the route corridor,
 * has no shared-hail distance cap, consumes no hail slot, and may leave the
 * Mombasa service area.
 */
async function evaluateCharterLocation(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<Omit<OffstageQuote, "resolvedAddress" | "suggestions">> {
  await requireJourneyStage(routeId, journeyStageId, stages);
  if (!isValidGeoLocation(location)) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const nearestStage = nearestConfiguredStage(stages.filter((stage) => stage.order > 0), location) ??
    findNearestOffstageStage(stages, location);

  // A timeout on the distance call must not cost the charter: the base fare
  // still applies, with no mileage component, and the passenger is told.
  let distanceMeters = 0;
  let degraded = false;
  try {
    distanceMeters = await stageToDoorDistance(nearestStage, location, direction);
  } catch (error) {
    if (!(error instanceof OffstageQuoteError) || error.code !== "QUOTE_UNAVAILABLE") throw error;
    degraded = true;
  }

  return {
    nearestStage,
    location,
    distanceMeters,
    degraded,
    warnings: degraded ? [OFFSTAGE_FALLBACK_NOTE] : charterDistanceWarnings(distanceMeters),
  };
}

/** Price a pinned charter destination after measuring the road distance. */
export async function quoteCharterCoordinate(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<OffstageQuote> {
  return {
    ...(await evaluateCharterLocation(routeId, journeyStageId, location, stages, direction)),
    resolvedAddress: null,
    suggestions: [],
  };
}

/** Geocode a typed charter destination and price it. */
export async function quoteCharterAddress(
  routeId: string,
  address: string,
  journeyStageId: string,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
): Promise<OffstageQuote> {
  await requireJourneyStage(routeId, journeyStageId, stages);
  const query = address.trim();
  if (query.length < 5 || query.length > 200) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const candidates = await geocodeCandidates(query, stages);
  if (candidates.length === 0) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const [match, ...alternatives] = candidates;
  const quote = await evaluateCharterLocation(routeId, journeyStageId, match.location, stages, direction);
  return {
    ...quote,
    resolvedAddress: match.label,
    suggestions: alternatives.slice(0, 3).map((candidate) => ({
      label: candidate.label,
      latitude: candidate.location.latitude,
      longitude: candidate.location.longitude,
    })),
  };
}

export { OFFSTAGE_LONG_DETOUR_METERS, OFFSTAGE_MAX_ROAD_DISTANCE_METERS, OFFSTAGE_ROUTE_CORRIDOR_METERS };
