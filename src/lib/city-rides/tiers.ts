/**
 * City Ride tiers. A tier is publicly offerable only when its catalogue row is
 * enabled AND its own versioned, approved, active fare rule exists. No tier
 * price is ever invented from another tier's parameters.
 */
import { db } from "@/lib/db";
import { DriverError } from "@/lib/driver/errors";

export const CITY_RIDE_TIER_KEYS = ["standard", "comfort", "executive"] as const;
export type CityRideTierKey = (typeof CITY_RIDE_TIER_KEYS)[number];

/** The original pilot tariff lives under "city_ride"; other tiers get their own rule namespace. */
export function cityRideTierService(tier: string): string {
  if (!(CITY_RIDE_TIER_KEYS as readonly string[]).includes(tier)) {
    throw new DriverError(400, "INVALID_TIER", "Unknown City Ride tier.");
  }
  return tier === "standard" ? "city_ride" : `city_ride_${tier}`;
}

export async function availableCityRideTiers() {
  const [tiers, rules] = await Promise.all([
    db.cityRideTier.findMany({ where: { enabled: true }, orderBy: { sortOrder: "asc" } }),
    db.fareRule.findMany({
      where: { status: "approved", active: true },
      orderBy: { version: "desc" },
    }),
  ]);
  const activeByService = new Map<string, (typeof rules)[number]>();
  for (const rule of rules) {
    if (!activeByService.has(rule.service)) activeByService.set(rule.service, rule);
  }
  return tiers.flatMap((tier) => {
    const rule = activeByService.get(cityRideTierService(tier.key));
    return rule ? [{ ...tier, rule }] : [];
  });
}
