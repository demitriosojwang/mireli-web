import type { Prisma } from "@prisma/client";

// Preserve the original stored values; all seven non-empty combinations fit
// the existing Driver.rideService string column without a database migration.
export const RIDE_SERVICES = ["sgr", "airport", "both", "city", "sgr_city", "airport_city", "all"] as const;
export type RideService = typeof RIDE_SERVICES[number];
export const SERVICE_LABELS = {
  sgr: ["sgr"], airport: ["airport"], both: ["sgr", "airport"],
  city: ["city"], sgr_city: ["sgr", "city"], airport_city: ["airport", "city"],
  all: ["sgr", "airport", "city"],
} as const;
export const SGR_SERVICES: string[] = ["sgr", "both", "sgr_city", "all"];
export const AIRPORT_SERVICES: string[] = ["airport", "both", "airport_city", "all"];
export const CITY_SERVICES: string[] = ["city", "sgr_city", "airport_city", "all"];
export const isRideService = (value: unknown): value is RideService =>
  typeof value === "string" && (RIDE_SERVICES as readonly string[]).includes(value);
const AIRPORT_LEAD_MS = 30 * 60_000;
const AIRPORT_DURATION_MS = 4 * 60 * 60_000;

/** Called with the driver's row locked by the shared dispatch paths. */
export async function airportConflict(tx: Prisma.TransactionClient, driverId: string, start: Date, end: Date, exceptId?: string) {
  return Boolean(await tx.airportTransfer.findFirst({
    where: {
      driverId,
      ...(exceptId ? { id: { not: exceptId } } : {}),
      OR: [
        { status: "in_progress" },
        {
          pickupAt: { gt: new Date(start.getTime() - AIRPORT_DURATION_MS), lt: new Date(end.getTime() + AIRPORT_LEAD_MS) },
          status: "confirmed",
        },
      ],
    },
    select: { id: true },
  }));
}

export function airportWindow(pickup: Date) {
  return {
    start: new Date(pickup.getTime() - AIRPORT_LEAD_MS),
    end: new Date(pickup.getTime() + AIRPORT_DURATION_MS),
  };
}
