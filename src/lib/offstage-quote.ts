import "server-only";

import { GeoPlacesClient, SearchTextCommand } from "@aws-sdk/client-geo-places";
import { CalculateRoutesCommand, GeoRoutesClient } from "@aws-sdk/client-geo-routes";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import {
  distanceToRouteMeters,
  hasCompleteOffstageStageLocations,
  isMombasaCoastLocation,
  nearestOffstageStage,
  OFFSTAGE_ROUTE_CORRIDOR_METERS,
} from "@/lib/offstage-quote-core";
import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";
import type { GeoLocation, OffstageStage } from "@/lib/offstage-quote-core";

const LOCATION_REGION = "eu-north-1";
export { hasCompleteOffstageStageLocations } from "@/lib/offstage-quote-core";
export type { OffstageStage } from "@/lib/offstage-quote-core";

export class OffstageQuoteError extends Error {
  constructor(
    readonly code: "OFFSTAGE_NOT_ENABLED" | "ADDRESS_NOT_FOUND" | "LOCATION_OFF_ROUTE" | "NO_DRIVING_ROUTE" | "QUOTE_UNAVAILABLE",
  ) {
    super(code);
    this.name = "OffstageQuoteError";
  }
}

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

async function quoteResolvedOffstageLocation(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
) {
  if (!isOffstageQuoteRouteEnabled(routeId)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  if (!isMombasaCoastLocation(location)) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");
  if (!hasCompleteOffstageStageLocations(stages)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");

  const validStages = stages.filter((stage) => stage.order > 0);
  const journeyStage = validStages.find((stage) => stage.id === journeyStageId);
  if (!journeyStage) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");

  // Rebuild the selected trip's terminus-to-stage road path on the server.
  // The client map performs the same check for instant feedback; this check is
  // authoritative so a modified request cannot quote an off-route address.
  let routePoints: [number, number][];
  try {
    const fromTerminus: [number, number] = [PASSENGER_TERMINUS.lng, PASSENGER_TERMINUS.lat];
    const toStage: [number, number] = [journeyStage.lng, journeyStage.lat];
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

  if (distanceToRouteMeters(location, routePoints) > OFFSTAGE_ROUTE_CORRIDOR_METERS) {
    throw new OffstageQuoteError("LOCATION_OFF_ROUTE");
  }

  const nearestStage = findNearestOffstageStage(validStages, location);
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
    return { nearestStage, location, distanceMeters: Math.round(distanceMeters) };
  } catch (error) {
    if (error instanceof OffstageQuoteError) throw error;
    throw new OffstageQuoteError("QUOTE_UNAVAILABLE");
  }
}

/** Quote a map-selected coordinate after checking it is on the selected trip's route. */
export function quoteOffstageCoordinate(
  routeId: string,
  journeyStageId: string,
  location: GeoLocation,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
) {
  return quoteResolvedOffstageLocation(routeId, journeyStageId, location, stages, direction);
}

/**
 * Geocode once, then use the same route-bound check and distance calculation
 * as a map-selected pin.
 */
export async function quoteOffstageAddress(
  routeId: string,
  address: string,
  journeyStageId: string,
  stages: OffstageStage[],
  direction: "FROM_TERMINUS" | "TO_TERMINUS",
) {
  if (!isOffstageQuoteRouteEnabled(routeId)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");

  if (!hasCompleteOffstageStageLocations(stages)) throw new OffstageQuoteError("OFFSTAGE_NOT_ENABLED");
  const validStages = stages.filter((stage) => stage.order > 0);
  const query = address.trim();
  if (query.length < 5 || query.length > 200) throw new OffstageQuoteError("ADDRESS_NOT_FOUND");

  const centroid = validStages.reduce((result, stage) => ({
    longitude: result.longitude + stage.lng / validStages.length,
    latitude: result.latitude + stage.lat / validStages.length,
  }), { longitude: 0, latitude: 0 });

  let location: GeoLocation;
  try {
    const geocode = await new GeoPlacesClient({ region: LOCATION_REGION, maxAttempts: 1 }).send(
      new SearchTextCommand({
        QueryText: query,
        MaxResults: 1,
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
    const position = geocode.ResultItems?.[0]?.Position;
    if (!position || position.length !== 2 || !position.every(Number.isFinite)) {
      throw new OffstageQuoteError("ADDRESS_NOT_FOUND");
    }
    location = { longitude: position[0], latitude: position[1] };
    if (!isMombasaCoastLocation(location)) {
      throw new OffstageQuoteError("ADDRESS_NOT_FOUND");
    }
  } catch (error) {
    if (error instanceof OffstageQuoteError) throw error;
    throw new OffstageQuoteError("QUOTE_UNAVAILABLE");
  }

  return quoteResolvedOffstageLocation(routeId, journeyStageId, location, stages, direction);
}
