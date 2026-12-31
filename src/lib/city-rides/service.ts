/**
 * City Ride server services: versioned tariff administration, public quotes,
 * booking creation and the shared service catalogue.
 *
 * Draft tariffs never price a public quote. A tariff must be approved and then
 * activated, and the Mireli Ride service must be approved and enabled in the
 * catalogue. Every admin change is written to the audit log.
 */
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { normalizePhone } from "@/lib/session";
import {
  calculateCityRideFare,
  parseCityRideTariff,
  parseDistanceKmToMeters,
  validateCityRideTariff,
  type CityRideFareQuote,
  type CityRideTariff,
} from "@/lib/city-ride-pricing";
import {
  SERVICE_BY_KEY,
  SERVICE_DEFINITIONS,
  canApproveService,
  isServiceKey,
  isServicePubliclyAvailable,
  parseRegions,
  type ServiceCatalogueState,
} from "@/lib/services/catalogue";
import { lockCityRideRow, lockCityRideRules } from "@/lib/city-rides/row-lock";
import { CITY_RIDE_TIER_KEYS, cityRideTierService } from "@/lib/city-rides/tiers";
import { parseReserveSchedule } from "@/lib/reserve/schedule";
import { createHireQuote } from "@/lib/hire/quote";
import { HIRE_RULE_SERVICE } from "@/lib/hire/rules";

export const CITY_RIDE_RULE_SERVICE = "city_ride";
export const CITY_RIDE_CATALOGUE_KEY = "ride";
export const CITY_RIDE_QUOTE_VALID_MS = 15 * 60_000;

type Actor = { id: string; name: string };

export type FareRuleView = {
  id: string;
  service: string;
  version: number;
  status: string;
  active: boolean;
  parameters: CityRideTariff;
  parametersJson: string;
  currency: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  note: string | null;
  createdAt: string;
};

function serializeRule(rule: {
  id: string; service: string; version: number; status: string; active: boolean;
  parametersJson: string; currency: string; createdBy: string;
  approvedBy: string | null; approvedAt: Date | null;
  activatedBy: string | null; activatedAt: Date | null;
  note: string | null; createdAt: Date;
}): FareRuleView {
  return {
    id: rule.id,
    service: rule.service,
    version: rule.version,
    status: rule.status,
    active: rule.active,
    parameters: parseCityRideTariff(rule.parametersJson),
    parametersJson: rule.parametersJson,
    currency: rule.currency,
    createdBy: rule.createdBy,
    approvedBy: rule.approvedBy,
    approvedAt: rule.approvedAt?.toISOString() ?? null,
    activatedBy: rule.activatedBy,
    activatedAt: rule.activatedAt?.toISOString() ?? null,
    note: rule.note,
    createdAt: rule.createdAt.toISOString(),
  };
}

function serializeQuote(quote: {
  id: string; reference: string; service: string; ruleId: string; ruleVersion: number;
  parametersJson: string; currency: string; tier?: string; scheduledFor?: Date | null; hireHours?: number | null; distanceMeters: number;
  distanceChargeMinor: number; minimumApplied: boolean; driverFareMinor: number;
  accessFeeBeforeRoundingMinor: number; accessFeeMinor: number; totalMinor: number;
  status: string; validUntil: Date; createdAt: Date; confirmedAt: Date | null;
}) {
  return {
    id: quote.id,
    reference: quote.reference,
    service: quote.service,
    tier: quote.tier ?? "standard",
    scheduledFor: quote.scheduledFor?.toISOString() ?? null,
    hireHours: quote.hireHours ?? null,
    ruleId: quote.ruleId,
    ruleVersion: quote.ruleVersion,
    currency: quote.currency,
    distanceMeters: quote.distanceMeters,
    distanceChargeMinor: quote.distanceChargeMinor,
    minimumApplied: quote.minimumApplied,
    driverFareMinor: quote.driverFareMinor,
    accessFeeBeforeRoundingMinor: quote.accessFeeBeforeRoundingMinor,
    accessFeeMinor: quote.accessFeeMinor,
    totalMinor: quote.totalMinor,
    status: quote.status,
    validUntil: quote.validUntil.toISOString(),
    createdAt: quote.createdAt.toISOString(),
    confirmedAt: quote.confirmedAt?.toISOString() ?? null,
  };
}

type CityRideBookingRow = {
  id: string; code: string; quoteId: string; passengerId: string | null;
  passengerName: string; passengerPhone: string; pickupLabel: string;
  pickupLat: number | null; pickupLng: number | null;
  dropoffLabel: string; dropoffLat: number | null; dropoffLng: number | null;
  tier: string; scheduledFor?: Date | null; hireHours?: number | null; distanceMeters: number; ruleId: string; ruleVersion: number;
  driverFareMinor: number; accessFeeMinor: number; totalMinor: number;
  currency: string; status: string; paymentStatus: string; driverId: string | null;
  paymentReference: string | null; paidAt: Date | null; completedAt: Date | null;
  cancelledAt: Date | null; createdAt: Date;
};

function serializeBooking(booking: CityRideBookingRow) {
  return {
    id: booking.id,
    code: booking.code,
    quoteId: booking.quoteId,
    passengerId: booking.passengerId,
    passengerName: booking.passengerName,
    passengerPhone: booking.passengerPhone,
    pickup: { label: booking.pickupLabel, lat: booking.pickupLat, lng: booking.pickupLng },
    dropoff: { label: booking.dropoffLabel, lat: booking.dropoffLat, lng: booking.dropoffLng },
    tier: booking.tier,
    scheduledFor: booking.scheduledFor?.toISOString() ?? null,
    hireHours: booking.hireHours ?? null,
    distanceMeters: booking.distanceMeters,
    ruleId: booking.ruleId,
    ruleVersion: booking.ruleVersion,
    driverFareMinor: booking.driverFareMinor,
    accessFeeMinor: booking.accessFeeMinor,
    totalMinor: booking.totalMinor,
    currency: booking.currency,
    status: booking.status,
    paymentStatus: booking.paymentStatus,
    driverId: booking.driverId,
    paymentReference: booking.paymentReference,
    paidAt: booking.paidAt?.toISOString() ?? null,
    completedAt: booking.completedAt?.toISOString() ?? null,
    cancelledAt: booking.cancelledAt?.toISOString() ?? null,
    createdAt: booking.createdAt.toISOString(),
  };
}

// ─── Fare rule administration ────────────────────────────────────────────────

export async function listCityRideRules(): Promise<FareRuleView[]> {
  const rules = await db.fareRule.findMany({
    where: { service: CITY_RIDE_RULE_SERVICE },
    orderBy: { version: "desc" },
  });
  return rules.map(serializeRule);
}

export async function getActiveCityRideRule() {
  return db.fareRule.findFirst({
    where: { service: CITY_RIDE_RULE_SERVICE, status: "approved", active: true },
    orderBy: { version: "desc" },
  });
}

export async function createCityRideDraftRule(input: {
  parameters: unknown;
  note?: string;
  actor: Actor;
}): Promise<FareRuleView> {
  const tariff = validateCityRideTariff(input.parameters);
  const note = typeof input.note === "string" && input.note.trim() ? text(input.note, "Note", 1, 500) : null;
  const created = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const latest = await tx.fareRule.findFirst({
      where: { service: CITY_RIDE_RULE_SERVICE },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    return tx.fareRule.create({
      data: {
        service: CITY_RIDE_RULE_SERVICE,
        version,
        status: "draft",
        active: false,
        parametersJson: JSON.stringify(tariff),
        currency: "KES",
        createdBy: input.actor.name,
        note,
      },
    });
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.name,
    actorRole: "finance",
    action: "pricing.city_ride.draft",
    entity: "fare_rule",
    entityId: created.id,
    metadata: { version: created.version, parameters: tariff },
  });
  return serializeRule(created);
}

export async function approveCityRideRule(ruleId: string, actor: Actor): Promise<FareRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== CITY_RIDE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Fare rule not found.");
    }
    if (rule.status !== "draft") {
      throw new DriverError(409, "RULE_NOT_DRAFT", "Only a draft tariff can be approved.");
    }
    return tx.fareRule.update({
      where: { id: rule.id },
      data: { status: "approved", approvedBy: actor.name, approvedAt: new Date() },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.city_ride.approve",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function activateCityRideRule(ruleId: string, actor: Actor): Promise<FareRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== CITY_RIDE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Fare rule not found.");
    }
    if (rule.status !== "approved") {
      throw new DriverError(409, "RULE_NOT_APPROVED", "A tariff must be approved before it can go live.");
    }
    await tx.fareRule.updateMany({
      where: { service: CITY_RIDE_RULE_SERVICE, active: true, id: { not: rule.id } },
      data: { active: false },
    });
    return tx.fareRule.update({
      where: { id: rule.id },
      data: { active: true, activatedBy: actor.name, activatedAt: new Date() },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.city_ride.activate",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function disableCityRideRule(ruleId: string, actor: Actor): Promise<FareRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== CITY_RIDE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Fare rule not found.");
    }
    if (!rule.active) throw new DriverError(409, "RULE_NOT_ACTIVE", "This tariff is not live.");
    return tx.fareRule.update({ where: { id: rule.id }, data: { active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.city_ride.disable",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function retireCityRideRule(ruleId: string, actor: Actor): Promise<FareRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== CITY_RIDE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Fare rule not found.");
    }
    if (rule.status === "retired") throw new DriverError(409, "RULE_ALREADY_RETIRED", "This tariff is already retired.");
    return tx.fareRule.update({
      where: { id: rule.id },
      data: { status: "retired", active: false },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.city_ride.retire",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

// ─── Service catalogue ───────────────────────────────────────────────────────

export async function listServiceCatalogue(): Promise<ServiceCatalogueState[]> {
  const rows = await db.serviceCatalogueEntry.findMany();
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return SERVICE_DEFINITIONS.map((definition) => {
    const row = byKey.get(definition.key);
    return {
      key: definition.key,
      name: row?.name ?? definition.name,
      description: row?.description ?? definition.description,
      rolloutPhase: row?.rolloutPhase ?? definition.rolloutPhase,
      implemented: definition.implemented,
      enabled: row?.enabled ?? false,
      approvalStatus: row?.approvalStatus ?? "draft",
      regions: parseRegions(row?.regionsJson),
    };
  });
}

export async function setServiceCatalogueState(input: {
  key: unknown;
  action: unknown;
  regions?: unknown;
  actor: Actor;
}): Promise<ServiceCatalogueState> {
  if (!isServiceKey(input.key)) throw new DriverError(400, "INVALID_SERVICE", "Unknown service.");
  const key = input.key;
  const action = input.action;
  const existing = await db.serviceCatalogueEntry.findUnique({ where: { key } });
  if (!existing) throw new DriverError(404, "SERVICE_NOT_FOUND", "Service catalogue entry not found.");
  let data: Prisma.ServiceCatalogueEntryUpdateInput;

  if (action === "approve") {
    if (!canApproveService(key)) {
      throw new DriverError(409, "SERVICE_NOT_IMPLEMENTED", "Only an implemented service can be approved.");
    }
    if (existing.approvalStatus !== "draft") {
      throw new DriverError(409, "SERVICE_NOT_DRAFT", "Only a draft service can be approved.");
    }
    data = { approvalStatus: "approved", updatedBy: input.actor.name };
  } else if (action === "enable") {
    if (!canApproveService(key)) {
      throw new DriverError(409, "SERVICE_NOT_IMPLEMENTED", "This service is not implemented yet and must stay disabled.");
    }
    if (existing.approvalStatus !== "approved") {
      throw new DriverError(409, "SERVICE_NOT_APPROVED", "Approve the service before enabling it.");
    }
    data = { enabled: true, updatedBy: input.actor.name };
  } else if (action === "disable") {
    data = { enabled: false, approvalStatus: "disabled", updatedBy: input.actor.name };
  } else if (action === "set_regions") {
    if (!Array.isArray(input.regions) || input.regions.length > 60) {
      throw new DriverError(400, "INVALID_REGIONS", "Regions must be a list of up to 60 names.");
    }
    const regions = [...new Set(input.regions.map((region) => {
      if (typeof region !== "string" || region.trim().length < 2 || region.trim().length > 60) {
        throw new DriverError(400, "INVALID_REGIONS", "Region names must be 2 to 60 characters.");
      }
      return region.trim();
    }))];
    data = { regionsJson: JSON.stringify(regions), updatedBy: input.actor.name };
  } else {
    throw new DriverError(400, "INVALID_ACTION", "Unknown catalogue action.");
  }

  const updated = await db.serviceCatalogueEntry.update({ where: { key }, data });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.name,
    actorRole: "finance",
    action: `catalogue.service.${String(action)}`,
    entity: "service_catalogue",
    entityId: key,
    metadata: { approvalStatus: updated.approvalStatus, enabled: updated.enabled },
  });
  return {
    key: updated.key,
    name: updated.name,
    description: updated.description,
    rolloutPhase: updated.rolloutPhase,
    implemented: SERVICE_BY_KEY[key].implemented,
    enabled: updated.enabled,
    approvalStatus: updated.approvalStatus,
    regions: parseRegions(updated.regionsJson),
  };
}

function idempotentBooking(existing: CityRideBookingRow, passengerId: string) {
  if (existing.passengerId !== passengerId) {
    throw new DriverError(409, "IDEMPOTENCY_CONFLICT", "This idempotency key was used for another booking.");
  }
  return serializeBooking(existing);
}

// ─── Public quoting and booking ──────────────────────────────────────────────

export async function createCityRideQuote(input: {
  distanceMeters?: unknown;
  distanceKm?: unknown;
  tier?: unknown;
  /** "ride" (default), "reserve" (scheduled private ride) or "hire" (hourly). */
  serviceKey?: unknown;
  /** Required when serviceKey is "reserve". */
  scheduledFor?: unknown;
  /** Required when serviceKey is "hire". */
  hireHours?: unknown;
  now?: Date;
}) {
  const catalogueKey = input.serviceKey === "reserve"
    ? "reserve"
    : input.serviceKey === "hire"
      ? "hire"
      : input.serviceKey === "executive"
        ? "executive"
        : CITY_RIDE_CATALOGUE_KEY;
  const entry = await db.serviceCatalogueEntry.findUnique({ where: { key: catalogueKey } });
  if (!entry || !isServicePubliclyAvailable(entry)) {
    throw new DriverError(
      503,
      "SERVICE_UNAVAILABLE",
      catalogueKey === "reserve"
        ? "Mireli Reserve is not open for public bookings yet."
        : catalogueKey === "hire"
          ? "Mireli Hire is not open for public bookings yet."
          : catalogueKey === "executive"
            ? "Mireli Executive is not open for public bookings yet."
            : "Mireli Ride is not open for public bookings yet.",
    );
  }
  if (catalogueKey === "hire") {
    return createHireQuote(input);
  }
  // A Reserve booking is the same engine with a scheduled pickup time.
  let scheduledFor: Date | null = null;
  if (catalogueKey === "reserve") {
    scheduledFor = parseReserveSchedule(input.scheduledFor, input.now ?? new Date()).scheduledFor;
  }
  // Optional priced tier. A tier is quotable only when its catalogue row is
  // enabled AND its own approved active tariff exists; anything else falls
  // back to the standard tariff rather than inventing a price.
  let tierKey = "standard";
  if (input.tier !== undefined && input.tier !== null && input.tier !== "") {
    if (typeof input.tier !== "string" || !CITY_RIDE_TIER_KEYS.includes(input.tier as never)) {
      throw new DriverError(400, "INVALID_TIER", "Unknown City Ride tier.");
    }
    if (input.tier !== "standard") {
      const [tierRow, tierRule] = await Promise.all([
        db.cityRideTier.findUnique({ where: { key: input.tier } }),
        db.fareRule.findFirst({
          where: { service: cityRideTierService(input.tier), status: "approved", active: true },
          orderBy: { version: "desc" },
        }),
      ]);
      if (!tierRow?.enabled || !tierRule) {
        throw new DriverError(409, "TIER_UNAVAILABLE", "That ride tier is not available right now.");
      }
      tierKey = input.tier;
    }
  }
  // Reserve prices off the same approved City Ride tariff; only the catalogue
  // gate and the pickup time differ. No separate Reserve tariff is invented.
  // Executive is its own service with its own approved tariff (service
  // "executive"); it never borrows the City Ride rate.
  const service = catalogueKey === "executive" ? "executive" : cityRideTierService(tierKey);
  let distanceMeters: number;
  try {
    if (input.distanceMeters !== undefined) {
      if (typeof input.distanceMeters !== "number" || !Number.isSafeInteger(input.distanceMeters)) {
        throw new RangeError("Distance must be whole metres.");
      }
      distanceMeters = input.distanceMeters;
    } else if (input.distanceKm !== undefined) {
      if (typeof input.distanceKm !== "number" && typeof input.distanceKm !== "string") {
        throw new RangeError("Distance is invalid.");
      }
      distanceMeters = parseDistanceKmToMeters(input.distanceKm);
    } else {
      throw new RangeError("Distance is required.");
    }
  } catch (error) {
    throw new DriverError(400, "INVALID_DISTANCE", error instanceof Error ? error.message : "Distance is invalid.");
  }

  const now = input.now ?? new Date();
  const saved = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx, true);
    const rule = await tx.fareRule.findFirst({
      where: { service, status: "approved", active: true },
      orderBy: { version: "desc" },
    });
    if (!rule) {
      throw new DriverError(503, "TARIFF_UNAVAILABLE", "No approved City Ride tariff is active.");
    }
    let tariff: CityRideTariff;
    try {
      tariff = parseCityRideTariff(rule.parametersJson);
    } catch {
      throw new DriverError(503, "TARIFF_INVALID", "The active City Ride tariff is invalid. Contact support.");
    }
    let quotedFare: CityRideFareQuote;
    try {
      quotedFare = calculateCityRideFare(tariff, distanceMeters);
    } catch (error) {
      throw new DriverError(400, "INVALID_DISTANCE", error instanceof Error ? error.message : "Distance is invalid.");
    }
    const quote = await tx.fareQuote.create({
      data: {
        reference: `CRQ-${randomBytes(5).toString("hex").toUpperCase()}`,
        service,
        ruleId: rule.id,
        ruleVersion: rule.version,
        parametersJson: rule.parametersJson,
        currency: quotedFare.currency,
        tier: tierKey,
        scheduledFor,
        distanceMeters,
        distanceChargeMinor: quotedFare.distanceChargeMinor,
        minimumApplied: quotedFare.minimumApplied,
        driverFareMinor: quotedFare.driverFareMinor,
        accessFeeBeforeRoundingMinor: quotedFare.accessFeeBeforeRoundingMinor,
        accessFeeMinor: quotedFare.accessFeeMinor,
        totalMinor: quotedFare.totalMinor,
        status: "quoted",
        validUntil: new Date(now.getTime() + CITY_RIDE_QUOTE_VALID_MS),
      },
    });
    return { quote, breakdown: quotedFare };
  });
  return { ...serializeQuote(saved.quote), breakdown: saved.breakdown };
}

export async function createCityRideBooking(input: {
  quoteId: unknown;
  passengerName: unknown;
  passengerPhone: unknown;
  pickupLabel: unknown;
  dropoffLabel: unknown;
  pickupLat?: unknown;
  pickupLng?: unknown;
  dropoffLat?: unknown;
  dropoffLng?: unknown;
  idempotencyKey?: unknown;
  passengerId: string;
  now?: Date;
}) {
  if (typeof input.passengerId !== "string" || input.passengerId.length < 1) {
    throw new DriverError(401, "UNAUTHENTICATED", "Sign in to book a City Ride.");
  }
  const passengerId = input.passengerId;
  if (typeof input.quoteId !== "string" || input.quoteId.length < 8 || input.quoteId.length > 80) {
    throw new DriverError(400, "INVALID_QUOTE", "A valid quote is required.");
  }
  const passengerName = text(input.passengerName, "Passenger name", 2, 100);
  if (typeof input.passengerPhone !== "string") throw new DriverError(400, "INVALID_PHONE", "A valid M-Pesa phone number is required.");
  const phone = normalizePhone(input.passengerPhone);
  if (!phone) throw new DriverError(400, "INVALID_PHONE", "A valid M-Pesa phone number is required.");
  const pickupLabel = text(input.pickupLabel, "Pickup", 2, 200);
  const dropoffLabel = text(input.dropoffLabel, "Drop-off", 2, 200);
  const coordinate = (value: unknown, min: number, max: number, label: string): number | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
      throw new DriverError(400, "INVALID_LOCATION", `${label} coordinate is invalid.`);
    }
    return value;
  };
  const pickupLat = coordinate(input.pickupLat, -90, 90, "Pickup latitude");
  const pickupLng = coordinate(input.pickupLng, -180, 180, "Pickup longitude");
  const dropoffLat = coordinate(input.dropoffLat, -90, 90, "Drop-off latitude");
  const dropoffLng = coordinate(input.dropoffLng, -180, 180, "Drop-off longitude");
  let idempotencyKey: string | null = null;
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    if (typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 100) {
      throw new DriverError(400, "INVALID_REQUEST_KEY", "Idempotency key is invalid.");
    }
    idempotencyKey = input.idempotencyKey;
  }
  if (idempotencyKey) {
    const existing = await db.cityRideBooking.findUnique({ where: { idempotencyKey } });
    if (existing) return idempotentBooking(existing, passengerId);
  }
  const now = input.now ?? new Date();

  let created: ReturnType<typeof serializeBooking>;
  try {
    created = await db.$transaction(async (tx) => {
      await lockCityRideRules(tx, true);
      if (idempotencyKey) {
        const existing = await tx.cityRideBooking.findUnique({ where: { idempotencyKey } });
        if (existing) return idempotentBooking(existing, passengerId);
      }
      await lockCityRideRow(tx, "FareQuote", input.quoteId as string);
      const quote = await tx.fareQuote.findUnique({ where: { id: input.quoteId as string } });
      if (!quote || ![CITY_RIDE_RULE_SERVICE, HIRE_RULE_SERVICE, "executive", ...CITY_RIDE_TIER_KEYS.filter((key) => key !== "standard").map(cityRideTierService)].includes(quote.service)) {
        throw new DriverError(404, "QUOTE_NOT_FOUND", "Quote not found.");
      }
      if (quote.status !== "quoted") {
        throw new DriverError(409, "QUOTE_ALREADY_USED", "This quote has already been used or is no longer valid.");
      }
      if (quote.validUntil <= now) {
        throw new DriverError(409, "QUOTE_EXPIRED", "This quote has expired. Request a new quote.");
      }
      // Gate on the service the quote belongs to: hire, executive, reserve
      // (scheduledFor set) or ride. Each service has its own catalogue entry.
      const catalogueKey = quote.service === HIRE_RULE_SERVICE
        ? "hire"
        : quote.service === "executive"
          ? "executive"
          : quote.scheduledFor
            ? "reserve"
            : CITY_RIDE_CATALOGUE_KEY;
      const entry = await tx.serviceCatalogueEntry.findUnique({ where: { key: catalogueKey } });
      if (!entry || !isServicePubliclyAvailable(entry)) {
        throw new DriverError(
          503,
          "SERVICE_UNAVAILABLE",
          catalogueKey === "hire"
            ? "Mireli Hire is not open for public bookings yet."
            : catalogueKey === "executive"
              ? "Mireli Executive is not open for public bookings yet."
              : catalogueKey === "reserve"
                ? "Mireli Reserve is not open for public bookings yet."
                : "Mireli Ride is not open for public bookings yet.",
        );
      }
      const rule = await tx.fareRule.findUnique({ where: { id: quote.ruleId } });
      if (!rule || rule.service !== quote.service || rule.status !== "approved" || !rule.active ||
          rule.version !== quote.ruleVersion || rule.parametersJson !== quote.parametersJson) {
        throw new DriverError(409, "TARIFF_CHANGED", "The active tariff changed. Request a new quote.");
      }
      const claimed = await tx.fareQuote.updateMany({
        where: { id: quote.id, status: "quoted", validUntil: { gt: now } },
        data: { status: "confirmed", confirmedAt: now },
      });
      if (claimed.count !== 1) {
        throw new DriverError(409, "QUOTE_ALREADY_USED", "This quote has already been used or is no longer valid.");
      }
      return serializeBooking(await tx.cityRideBooking.create({
        data: {
          code: `CR-${randomBytes(4).toString("hex").toUpperCase()}`,
          quoteId: quote.id,
          passengerId,
          passengerName,
          passengerPhone: phone,
          pickupLabel,
          pickupLat,
          pickupLng,
          dropoffLabel,
          dropoffLat,
          dropoffLng,
          distanceMeters: quote.distanceMeters,
          tier: quote.tier,
          scheduledFor: quote.scheduledFor,
          hireHours: quote.hireHours,
          ruleId: quote.ruleId,
          ruleVersion: quote.ruleVersion,
          parametersJson: quote.parametersJson,
          driverFareMinor: quote.driverFareMinor,
          accessFeeMinor: quote.accessFeeMinor,
          totalMinor: quote.totalMinor,
          currency: quote.currency,
          idempotencyKey,
        },
      }));
    });
  } catch (error) {
    if (idempotencyKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await db.cityRideBooking.findUnique({ where: { idempotencyKey } });
      if (existing) return idempotentBooking(existing, passengerId);
    }
    throw error;
  }
  await audit({
    actorId: passengerId,
    actorName: passengerName,
    actorRole: "passenger",
    action: "city_ride.booking.create",
    entity: "city_ride_booking",
    entityId: created.id,
    metadata: {
      code: created.code,
      ruleVersion: created.ruleVersion,
      driverFareMinor: created.driverFareMinor,
      accessFeeMinor: created.accessFeeMinor,
      totalMinor: created.totalMinor,
    },
  });
  return created;
}

type PassengerDriverRow = {
  id: string;
  name: string;
  cabType: string;
  capacity: number;
  plate: string;
  rating: number;
};

/** Driver details a passenger may see for their own ride. Contact details stay internal. */
function serializePassengerDriver(driver: PassengerDriverRow | null) {
  if (!driver) return null;
  return {
    name: driver.name,
    vehicle: driver.cabType,
    capacity: driver.capacity,
    plate: driver.plate,
    rating: driver.rating,
  };
}

export async function listPassengerCityRideBookings(passengerId: string) {
  const rows = await db.cityRideBooking.findMany({
    where: { passengerId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const driverIds = [...new Set(rows.map((row) => row.driverId).filter((id): id is string => Boolean(id)))];
  const drivers = driverIds.length
    ? await db.driver.findMany({
        where: { id: { in: driverIds } },
        select: { id: true, name: true, cabType: true, capacity: true, plate: true, rating: true },
      })
    : [];
  const driverById = new Map(drivers.map((driver) => [driver.id, driver]));
  return rows.map((row) => ({
    ...serializeBooking(row),
    driver: row.driverId ? serializePassengerDriver(driverById.get(row.driverId) ?? null) : null,
  }));
}
