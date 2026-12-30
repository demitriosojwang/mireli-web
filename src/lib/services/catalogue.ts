/**
 * Shared Mireli service catalogue.
 *
 * One catalogue controls what public customers can see and book. A service is
 * publicly available only when it is implemented, approved and enabled in the
 * database. Draft or unimplemented services stay disabled.
 */

export const SERVICE_KEYS = [
  "sgr",
  "airport",
  "ride",
  "reserve",
  "hire",
  "shuttle",
  "executive",
  "events",
  "tours",
  "business",
  "partners",
  "intercity",
  "delivery",
  "fleet",
] as const;

export type ServiceKey = (typeof SERVICE_KEYS)[number];

export type ServiceDefinition = {
  key: ServiceKey;
  name: string;
  description: string;
  rolloutPhase: 1 | 2 | 3 | 4;
  /** True when the service has a working quote, booking, payment and fulfilment path. */
  implemented: boolean;
};

export const SERVICE_DEFINITIONS: readonly ServiceDefinition[] = [
  { key: "sgr", name: "Mireli SGR", description: "Existing train-anchored SGR transfers and shared stage rides.", rolloutPhase: 1, implemented: true },
  { key: "airport", name: "Mireli Airport", description: "Existing private airport transfers and airport shuttle slots.", rolloutPhase: 1, implemented: true },
  { key: "ride", name: "Mireli Ride", description: "Immediate point-to-point city rides with one upfront price shown before you pay.", rolloutPhase: 2, implemented: true },
  { key: "reserve", name: "Mireli Reserve", description: "Scheduled private rides, advance reservations, guest and return bookings.", rolloutPhase: 2, implemented: false },
  { key: "hire", name: "Mireli Hire", description: "Hourly and full-day chauffeured vehicles with included hours, kilometres and excess charges.", rolloutPhase: 2, implemented: false },
  { key: "shuttle", name: "Mireli Shuttle", description: "Scheduled shared vehicle routes sold per seat with stops, capacity and occupancy.", rolloutPhase: 3, implemented: false },
  { key: "executive", name: "Mireli Executive", description: "Premium transfers with professional eligible drivers.", rolloutPhase: 3, implemented: false },
  { key: "events", name: "Mireli Events", description: "Group transport with multiple vehicles and custom quotations.", rolloutPhase: 2, implemented: false },
  { key: "tours", name: "Mireli Tours", description: "Excursions, tourism itineraries and approved tour operator packages.", rolloutPhase: 3, implemented: false },
  { key: "business", name: "Mireli Business", description: "Company accounts, staff transport, approvals, spending limits, invoices and reporting.", rolloutPhase: 3, implemented: false },
  { key: "partners", name: "Mireli Partners", description: "Hotel, Airbnb and travel-agency booking links, QR codes and referral reconciliation.", rolloutPhase: 2, implemented: false },
  { key: "intercity", name: "Mireli Intercity", description: "Licensed operator schedules, ticket availability and seat reservations.", rolloutPhase: 4, implemented: false },
  { key: "delivery", name: "Mireli Delivery", description: "Permitted parcel and document booking, delivery confirmation and tracking.", rolloutPhase: 4, implemented: false },
  { key: "fleet", name: "Mireli Fleet", description: "Operator vehicle and driver management, scheduling, utilisation and earnings analytics.", rolloutPhase: 4, implemented: false },
] as const;

export const SERVICE_BY_KEY: Record<ServiceKey, ServiceDefinition> = Object.fromEntries(
  SERVICE_DEFINITIONS.map((definition) => [definition.key, definition]),
) as Record<ServiceKey, ServiceDefinition>;

export function isServiceKey(value: unknown): value is ServiceKey {
  return typeof value === "string" && (SERVICE_KEYS as readonly string[]).includes(value);
}

export type ServiceCatalogueState = {
  key: string;
  name: string;
  description: string;
  rolloutPhase: number;
  implemented: boolean;
  enabled: boolean;
  approvalStatus: string;
  regions: string[];
};

/** Public visibility requires both approval and enablement, plus real code. */
export function isServicePubliclyAvailable(entry: {
  key: string;
  enabled: boolean;
  approvalStatus: string;
}): boolean {
  if (!entry.enabled || entry.approvalStatus !== "approved") return false;
  if (!isServiceKey(entry.key)) return false;
  return SERVICE_BY_KEY[entry.key].implemented;
}

/** Only services that exist end-to-end may move out of the draft state. */
export function canApproveService(key: unknown): key is ServiceKey {
  return isServiceKey(key) && SERVICE_BY_KEY[key].implemented;
}

export function parseRegions(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

/** Mireli is open countrywide — all 47 counties of Kenya are valid service regions. */
export const KENYA_SERVICE_REGIONS = [
  "Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa",
  "Homa Bay", "Isiolo", "Kajiado", "Kakamega", "Kericho", "Kiambu", "Kilifi",
  "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu",
  "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa",
  "Murang'a", "Nairobi", "Nakuru", "Nandi", "Narok", "Nyamira", "Nyandarua",
  "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi",
  "Trans Nzoia", "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot",
] as const;
