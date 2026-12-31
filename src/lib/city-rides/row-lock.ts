import type { Prisma } from "@prisma/client";

/**
 * Postgres advisory and row locks keep concurrent quote, booking and payment
 * writers consistent. The local preview runs on SQLite (a `file:` URL), where
 * SQLite's single-writer transactions already serialize writers, so these
 * lock statements are skipped for that database only. Every Postgres
 * deployment keeps the original locking behaviour.
 */
export function usesRowLocks() {
  return !(process.env.DATABASE_URL ?? "").trim().toLowerCase().startsWith("file:");
}

export async function lockCityRideRules(tx: Prisma.TransactionClient, shared = false) {
  if (!usesRowLocks()) return;
  const key = "city_ride_rules:city_ride";
  // pg_advisory_xact_lock returns void, which Prisma's $queryRaw cannot
  // deserialize; $executeRaw runs it without trying to read a result column.
  if (shared) await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${key}))`;
  else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

export async function lockCityRideRow(
  tx: Prisma.TransactionClient,
  table: "CityRideBooking" | "FareQuote" | "ServiceRequest",
  id: string,
) {
  if (!usesRowLocks()) return;
  if (table === "CityRideBooking") {
    await tx.$queryRaw`SELECT "id" FROM "CityRideBooking" WHERE "id" = ${id} FOR UPDATE`;
  } else if (table === "ServiceRequest") {
    await tx.$queryRaw`SELECT "id" FROM "ServiceRequest" WHERE "id" = ${id} FOR UPDATE`;
  } else {
    await tx.$queryRaw`SELECT "id" FROM "FareQuote" WHERE "id" = ${id} FOR UPDATE`;
  }
}
