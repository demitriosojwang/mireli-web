import { db } from "@/lib/db";
import { driverAccountBalance } from "./ledger";

/** Show only the last four digits of a payout number. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/[\s-]/g, "");
  if (digits.length <= 4) return "••••";
  return `${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
}

/** Show only the last four characters of an account reference. */
export function maskAccount(value: string): string {
  const clean = value.replace(/\s+/g, "");
  if (clean.length <= 4) return "••••";
  return `${"•".repeat(Math.max(0, clean.length - 4))}${clean.slice(-4)}`;
}

/**
 * The materialized wallet row is the fast path; if a driver has never earned,
 * there is no row yet and the ledger is still the answer.
 */
export async function driverWallet(driverId: string): Promise<{
  availableMinor: number;
  reservedMinor: number;
  version: number;
}> {
  const wallet = await db.driverWallet.findUnique({ where: { driverId } });
  if (wallet) {
    return { availableMinor: wallet.availableMinor, reservedMinor: wallet.reservedMinor, version: wallet.version };
  }
  const [availableMinor, reservedMinor] = await Promise.all([
    driverAccountBalance(db, "driver_available", driverId),
    driverAccountBalance(db, "driver_reserved", driverId),
  ]);
  return { availableMinor: Math.max(0, availableMinor), reservedMinor: Math.max(0, reservedMinor), version: 0 };
}
