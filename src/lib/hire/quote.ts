/**
 * Mireli Hire quoting — hourly and full-day chauffeured vehicles.
 *
 * A Hire quote is a FareQuote with service "hire" and hireHours set; the
 * pricing comes from the approved, active Hire FareRule (service "hire") and
 * nothing else. The booking, payment and ledger rails are the shared
 * City Ride ones: a hire is a City Ride booking with hireHours > 0 and a
 * hire-rule snapshot.
 */
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { DriverError, text } from "@/lib/driver/errors";
import { parseDistanceKmToMeters } from "@/lib/city-ride-pricing";
import { lockCityRideRules } from "@/lib/city-rides/row-lock";
import { isServicePubliclyAvailable } from "@/lib/services/catalogue";
import { calculateHireFare, parseHireHours, parseHireTariff, type HireFareQuote } from "./pricing";
import { HIRE_RULE_SERVICE } from "./rules";

const HIRE_QUOTE_VALID_MS = 15 * 60_000;

export type HireQuoteInput = {
  distanceMeters?: unknown;
  distanceKm?: unknown;
  hireHours?: unknown;
  now?: Date;
};

function parseDistance(input: HireQuoteInput): number {
  try {
    if (input.distanceMeters !== undefined) {
      if (typeof input.distanceMeters !== "number" || !Number.isSafeInteger(input.distanceMeters)) {
        throw new RangeError("Distance must be whole metres.");
      }
      return input.distanceMeters;
    }
    if (input.distanceKm !== undefined) {
      if (typeof input.distanceKm !== "number" && typeof input.distanceKm !== "string") {
        throw new RangeError("Distance is invalid.");
      }
      return parseDistanceKmToMeters(input.distanceKm);
    }
    throw new RangeError("Distance is required.");
  } catch (error) {
    throw new DriverError(400, "INVALID_DISTANCE", error instanceof Error ? error.message : "Distance is invalid.");
  }
}

/** Price a Hire quote from the approved, active Hire tariff and store it. */
export async function createHireQuote(input: HireQuoteInput) {
  const entry = await db.serviceCatalogueEntry.findUnique({ where: { key: "hire" } });
  if (!entry || !isServicePubliclyAvailable(entry)) {
    throw new DriverError(503, "SERVICE_UNAVAILABLE", "Mireli Hire is not open for public bookings yet.");
  }
  let hours: number;
  try {
    hours = parseHireHours(input.hireHours);
  } catch (error) {
    throw new DriverError(400, "INVALID_HOURS", error instanceof Error ? error.message : "Hours are invalid.");
  }
  const distanceMeters = parseDistance(input);
  const now = input.now ?? new Date();

  const saved = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx, true);
    const rule = await tx.fareRule.findFirst({
      where: { service: HIRE_RULE_SERVICE, status: "approved", active: true },
      orderBy: { version: "desc" },
    });
    if (!rule) {
      throw new DriverError(503, "TARIFF_UNAVAILABLE", "No approved Hire tariff is active.");
    }
    let tariff;
    try {
      tariff = parseHireTariff(rule.parametersJson);
    } catch {
      throw new DriverError(503, "TARIFF_INVALID", "The active Hire tariff is invalid. Contact support.");
    }
    let fare: HireFareQuote;
    try {
      fare = calculateHireFare(tariff, hours, distanceMeters);
    } catch (error) {
      throw new DriverError(400, "INVALID_HIRE_FARE", error instanceof Error ? error.message : "This hire cannot be priced.");
    }
    const quote = await tx.fareQuote.create({
      data: {
        reference: `HRQ-${randomBytes(5).toString("hex").toUpperCase()}`,
        service: HIRE_RULE_SERVICE,
        ruleId: rule.id,
        ruleVersion: rule.version,
        parametersJson: rule.parametersJson,
        currency: fare.currency,
        tier: "standard",
        scheduledFor: null,
        hireHours: hours,
        distanceMeters,
        // For a Hire quote distanceChargeMinor holds the base hourly charge
        // (hourly rate x billable hours); the excess-km charge is inside
        // driverFareMinor and is recomputed from the snapshot for display.
        distanceChargeMinor: fare.baseChargeMinor,
        minimumApplied: fare.minimumHoursApplied,
        driverFareMinor: fare.driverFareMinor,
        accessFeeBeforeRoundingMinor: fare.accessFeeBeforeRoundingMinor,
        accessFeeMinor: fare.accessFeeMinor,
        totalMinor: fare.totalMinor,
        status: "quoted",
        validUntil: new Date(now.getTime() + HIRE_QUOTE_VALID_MS),
      },
    });
    return { quote, breakdown: fare };
  });

  // Same flattened shape as a ride quote so the shared quote route and client
  // read one object; only service, hireHours and the breakdown arithmetic differ.
  return {
    id: saved.quote.id,
    reference: saved.quote.reference,
    service: saved.quote.service,
    tier: saved.quote.tier,
    scheduledFor: null,
    hireHours: saved.quote.hireHours,
    ruleId: saved.quote.ruleId,
    ruleVersion: saved.quote.ruleVersion,
    currency: saved.quote.currency,
    distanceMeters: saved.quote.distanceMeters,
    distanceChargeMinor: saved.quote.distanceChargeMinor,
    minimumApplied: saved.quote.minimumApplied,
    driverFareMinor: saved.quote.driverFareMinor,
    accessFeeBeforeRoundingMinor: saved.quote.accessFeeBeforeRoundingMinor,
    accessFeeMinor: saved.quote.accessFeeMinor,
    totalMinor: saved.quote.totalMinor,
    status: saved.quote.status,
    validUntil: saved.quote.validUntil.toISOString(),
    createdAt: saved.quote.createdAt.toISOString(),
    confirmedAt: saved.quote.confirmedAt?.toISOString() ?? null,
    breakdown: saved.breakdown,
  };
}

/** Validate the pickup label pair a Hire booking needs (same rules as a ride). */
export function hireText(value: unknown, label: string, min: number, max: number): string {
  return text(value, label, min, max);
}
