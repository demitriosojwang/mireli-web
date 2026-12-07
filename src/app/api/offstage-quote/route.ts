import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getPassengerSession } from "@/lib/session";
import { audit } from "@/lib/audit";
import { getConfig } from "@/lib/money";
import { calculateSharedOffstageFare } from "@/lib/pricing";
import { calculateCharterAtLocationFare } from "@/lib/charter-pricing";
import { getApprovedStageFare } from "@/lib/fare-catalogue";
import { bookingFeePerUnit, getPassengerStageFarePerSeat, getStageFareForVehicle, isPerRideVehicle } from "@/lib/vehicle-fares";
import { vehicleCategoryFromCabType } from "@/lib/vehicle-types";
import { isMombasaCoastLocation, isValidGeoLocation } from "@/lib/offstage-quote-core";
import {
  describeOffstageQuoteError,
  isOffstageQuoteRouteEnabled,
  OffstageQuoteError,
  quoteCharterAddress,
  quoteCharterCoordinate,
  quoteOffstageAddress,
  quoteOffstageCoordinate,
} from "@/lib/offstage-quote";
import { checkOffstageQuoteRateLimit } from "@/lib/offstage-quote-rate-limit";
import { OFFSTAGE_QUOTE_TTL_SECONDS, signOffstageQuote } from "@/lib/offstage-quote-token";
import { assessTrainFeasibility, OFFSTAGE_MAX_HAILS_PER_TRIP } from "@/lib/offstage-schedule";

/** Same quote, same person, same trip: reuse the paid Location result briefly. */
const QUOTE_CACHE_TTL_MS = 5 * 60_000;
const quoteCache = new Map<string, { body: Record<string, unknown>; expiresAt: number }>();

function response(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function fail(message: string, status: number, code: string, canPinOnRoute = false) {
  return response({ error: message, code, canPinOnRoute }, status);
}

/**
 * Price a desired-location hail before checkout — a shared seat or a whole-vehicle
 * charter. The passenger types or pinpoints a
 * place; this route resolves it, enforces the route corridor and distance
 * limit, and returns both the exact amount and a short-lived token that
 * checkout can redeem without repeating the paid Location calls.
 */
export async function POST(req: NextRequest) {
  const session = await getPassengerSession();
  if (!session) return fail("Refresh to start a booking session.", 401, "SESSION_REQUIRED");

  const body = await req.json().catch(() => ({}));
  const { routeId, tripId, direction, stageId, address, location } = body;
  const seats = body.seats === undefined ? 1 : body.seats;
  // A private charter reserves the whole vehicle: seat count and hail caps do
  // not apply, but the destination still needs a measured road distance.
  const charter = body.charter === true;

  if (typeof routeId !== "string" || typeof tripId !== "string" || typeof stageId !== "string" ||
      (direction !== "FROM_TERMINUS" && direction !== "TO_TERMINUS")) {
    return fail("Choose a trip and stop before quoting an address.", 400, "INVALID_REQUEST");
  }
  if (!charter && (!Number.isSafeInteger(seats) || seats < 1 || seats > 6)) {
    return fail("Choose between 1 and 6 seats.", 400, "INVALID_SEATS");
  }
  const hasAddress = typeof address === "string" && address.trim().length >= 5 && address.trim().length <= 200;
  const pin = typeof location === "object" && location !== null ? location as Record<string, unknown> : null;
  const hasPin = !!pin && typeof pin.lat === "number" && typeof pin.lng === "number";
  if (!hasAddress && !hasPin) {
    return fail("Type an address or pin the location on the route first.", 400, "LOCATION_REQUIRED");
  }
  if (hasPin && !isValidGeoLocation({ latitude: pin!.lat as number, longitude: pin!.lng as number })) {
    return fail("Choose a valid map pin.", 400, "INVALID_LOCATION");
  }
  if (!isOffstageQuoteRouteEnabled(routeId)) {
    return fail("Desired-location hail is not open on this route yet.", 409, "OFFSTAGE_NOT_ENABLED");
  }

  const [cfg, route] = await Promise.all([
    getConfig(),
    db.route.findUnique({ where: { id: routeId }, include: { stages: true } }),
  ]);
  if (!route || !route.active || route.serviceKind === "airport_shuttle") {
    return fail("This route is not currently open for booking.", 409, "ROUTE_UNAVAILABLE");
  }
  const stage = route.stages.find((candidate) => candidate.id === stageId && candidate.order > 0);
  if (!stage) return fail("Choose a published pickup or drop-off stop.", 409, "STAGE_UNAVAILABLE");

  const trip = await db.trip.findUnique({
    where: { id: tripId },
    select: {
      id: true,
      capacity: true,
      routeId: true,
      direction: true,
      trainId: true,
      shuttleSlotId: true,
      driver: { select: { cabType: true } },
    },
  });
  if (!trip || trip.routeId !== route.id || trip.direction !== direction || trip.shuttleSlotId ||
      !trip.trainId || !Number.isSafeInteger(trip.capacity) || trip.capacity < 1) {
    return fail("That cab is no longer available. Refresh and choose another.", 409, "TRIP_UNAVAILABLE");
  }
  const vehicleCategory = vehicleCategoryFromCabType(trip.driver?.cabType);
  const perRide = isPerRideVehicle(vehicleCategory);
  if (charter && perRide) {
    return fail("Motorbikes and tuk-tuks are not available for a private charter.", 400, "INVALID_SEATS");
  }
  const pricedSeats = charter ? trip.capacity : perRide ? 1 : seats;
  if (!charter && perRide && seats !== 1) {
    return fail("This motorbike or tuk-tuk booking covers one passenger ride.", 400, "INVALID_SEATS");
  }

  // One cab run takes a bounded number of address hails; checking before the
  // paid lookups stops a third passenger buying a detour the cab cannot serve.
  const hailsUsed = charter ? 0 : await db.booking.count({
    where: {
      OR: [{ tripId: trip.id }, { reservationTripId: trip.id }],
      homePickup: true,
      isCharter: false,
      status: { in: ["awaiting_payment", "confirmed", "boarded"] },
    },
  });
  if (!charter && hailsUsed >= OFFSTAGE_MAX_HAILS_PER_TRIP) {
    return fail(
      `This cab already has ${hailsUsed} address ${hailsUsed === 1 ? "hail" : "hails"} on this run, the most one cab takes so it still makes the train. Choose the SGR stage or another cab.`,
      409,
      "TRIP_HAIL_LIMIT",
    );
  }

  const cacheKey = [
    route.id, stage.id, trip.id, direction, charter ? "charter" : "shared", pricedSeats, trip.driver?.cabType ?? "", hailsUsed,
    // Group pins about 11 m apart so a small drag reuses one paid quote.
    hasPin
      ? `${(pin!.lat as number).toFixed(4)},${(pin!.lng as number).toFixed(4)}`
      : (address as string).trim().toLowerCase(),
  ].join("|");
  const cached = quoteCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return response(cached.body);
  }

  if (await checkOffstageQuoteRateLimit(session.id) === "limited") {
    return fail("Too many address quotes in a short time. Please wait a minute and try again.", 429, "QUOTE_RATE_LIMITED");
  }

  let quote;
  try {
    quote = charter
      ? hasPin
        ? await quoteCharterCoordinate(route.id, stage.id, { latitude: pin!.lat as number, longitude: pin!.lng as number }, route.stages, direction)
        : await quoteCharterAddress(route.id, String(address).trim(), stage.id, route.stages, direction)
      : hasPin
        ? await quoteOffstageCoordinate(route.id, stage.id, { latitude: pin!.lat as number, longitude: pin!.lng as number }, route.stages, direction)
        : await quoteOffstageAddress(route.id, String(address).trim(), stage.id, route.stages, direction);
  } catch (error) {
    if (error instanceof OffstageQuoteError) {
      const described = describeOffstageQuoteError(error);
      const status = error.code === "OFFSTAGE_NOT_ENABLED" ? 409
        : error.code === "QUOTE_UNAVAILABLE" ? 503
        : error.code === "ADDRESS_NOT_FOUND" ? 400
        : 422;
      await audit({
        actorId: session.id,
        actorName: session.name,
        actorRole: "passenger",
        action: "offstage.quote_failed",
        entity: "route",
        entityId: route.id,
        metadata: { code: error.code, stageId: stage.id, tripId: trip.id, seats: pricedSeats, mode: hasPin ? "pin" : "address" },
      });
      return fail(described.message, status, error.code, described.canPinOnRoute);
    }
    console.error("offstage quote failed", {
      code: typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "UNKNOWN",
    });
    return fail("We couldn't calculate the distance quote just now. Try again, or pin on the route.", 503, "QUOTE_UNAVAILABLE", true);
  }

  if (!charter && !isMombasaCoastLocation(quote.location)) {
    return fail("Choose a location in the Mombasa service area.", 400, "ADDRESS_NOT_FOUND", true);
  }

  // A detour that cannot reach the terminus before the train is not a warning:
  // the passenger would miss the train they are paying to catch.
  const feasibility = assessTrainFeasibility({
    direction,
    detourMeters: quote.distanceMeters,
    terminusArrivalBufferMinutes: cfg.terminusArrivalBufferMinutes,
  });
  if (feasibility.blocksBooking) {
    return fail(feasibility.message ?? "This detour would miss the train.", 422, "OFFSTAGE_TRAIN_AT_RISK", true);
  }

  const nearestStageFare = getStageFareForVehicle({
    stageName: quote.nearestStage.name,
    cabType: trip.driver?.cabType,
    capacity: trip.capacity,
    fallbackFare: getApprovedStageFare(quote.nearestStage.name) ?? quote.nearestStage.fare,
  });
  if (nearestStageFare === null || !Number.isSafeInteger(nearestStageFare) || nearestStageFare <= 0) {
    return fail("The nearest SGR stage does not have an approved fare yet.", 503, "FARE_UNAVAILABLE");
  }

  let totalAmount: number;
  let stageFarePerSeat: number;
  let surchargePerSeat: number;
  let totalSurcharge: number;
  let platformFeeAmount: number;
  let baseFareAmount = 0;
  let vatMinor = 0;
  try {
    if (charter) {
      // The sheet prices a charter per seat from the passenger-facing stage
      // fare (KSh 480 for a 4-seater, KSh 430 for 6, 10 and 11-seaters, both
      // including the KSh 50 seat fee), then adds KSh 100 and the per-seat road
      // distance before the 7% access fee.
      const perSeat = getPassengerStageFarePerSeat({
        stageName: quote.nearestStage.name,
        cabType: trip.driver?.cabType,
        capacity: trip.capacity,
        fallbackFare: getApprovedStageFare(quote.nearestStage.name) ?? quote.nearestStage.fare,
        configuredPerSeatFee: cfg.bookingFeeAmount,
      });
      if (perSeat === null || !Number.isSafeInteger(perSeat) || perSeat <= 0) {
        return fail("The nearest SGR stage does not have an approved fare yet.", 503, "FARE_UNAVAILABLE");
      }
      const charterFare = calculateCharterAtLocationFare({
        capacity: trip.capacity,
        stageFare: perSeat,
        distanceMeters: quote.distanceMeters,
      });
      stageFarePerSeat = perSeat;
      totalAmount = charterFare.totalAmount;
      surchargePerSeat = charterFare.surchargePerSeat;
      totalSurcharge = charterFare.surchargePerSeat * trip.capacity;
      platformFeeAmount = charterFare.accessFeeAmount;
      baseFareAmount = charterFare.baseFare;
      vatMinor = charterFare.vatMinor;
    } else {
      const sharedFare = calculateSharedOffstageFare(
        nearestStageFare,
        quote.distanceMeters,
        pricedSeats,
        bookingFeePerUnit(vehicleCategory, cfg.bookingFeeAmount),
      );
      stageFarePerSeat = nearestStageFare;
      totalAmount = sharedFare.totalAmount;
      surchargePerSeat = sharedFare.surchargePerSeat;
      totalSurcharge = sharedFare.totalSurcharge;
      platformFeeAmount = sharedFare.platformFeeAmount;
      vatMinor = sharedFare.vatMinor;
    }
  } catch {
    return fail("We couldn't confirm the fare for this location. Try a different pin.", 503, "FARE_UNAVAILABLE");
  }

  const quoteToken = signOffstageQuote({
    routeId: route.id,
    tripId: trip.id,
    direction,
    journeyStageId: stage.id,
    nearestStageId: quote.nearestStage.id,
    latitude: quote.location.latitude,
    longitude: quote.location.longitude,
    distanceMeters: quote.distanceMeters,
  });

  const payload = {
    quoteToken,
    expiresInSeconds: OFFSTAGE_QUOTE_TTL_SECONDS,
    tripId: trip.id,
    seats: pricedSeats,
    charter,
    totalAmount,
    stageFare: stageFarePerSeat,
    surchargePerSeat,
    totalSurcharge,
    platformFeeAmount,
    baseFare: baseFareAmount,
    vatMinor,
    distanceMeters: quote.distanceMeters,
    degraded: quote.degraded,
    latitude: quote.location.latitude,
    longitude: quote.location.longitude,
    nearestStageName: quote.nearestStage.name,
    resolvedAddress: quote.resolvedAddress,
    suggestions: quote.suggestions,
    warnings: [...quote.warnings, ...(feasibility.message ? [feasibility.message] : [])],
    hailsUsed,
    hailsLeft: Math.max(0, OFFSTAGE_MAX_HAILS_PER_TRIP - hailsUsed),
    feasibility,
  };

  if (quoteCache.size >= 300) quoteCache.clear();
  quoteCache.set(cacheKey, { body: payload, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS });

  await audit({
    actorId: session.id,
    actorName: session.name,
    actorRole: "passenger",
    action: "offstage.quote_ok",
    entity: "route",
    entityId: route.id,
    metadata: {
      stageId: stage.id,
      nearestStageId: quote.nearestStage.id,
      tripId: trip.id,
      seats: pricedSeats,
      distanceMeters: quote.distanceMeters,
      degraded: quote.degraded,
      totalAmount,
      charter,
      warnings: quote.warnings.length,
      suggestions: quote.suggestions.length,
      mode: hasPin ? "pin" : "address",
    },
  });

  return response(payload);
}
