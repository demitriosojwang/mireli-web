import { createHash } from "node:crypto";
import { db } from "@/lib/db";

/** Cost guard for the two paid Location calls an off-stage quote can make. */
export function offstageQuoteRateLimitKey(passengerId: string, now = Date.now()) {
  const passengerHash = createHash("sha256").update(passengerId).digest("hex").slice(0, 32);
  return { passengerHash, bucket: Math.floor(now / 60_000), now };
}

export async function checkOffstageQuoteRateLimit(
  passengerId: string,
  limits = { passengerPerMinute: 3, globalPerMinute: 60 },
): Promise<"ok" | "limited"> {
  const now = Date.now();
  const windowMs = 60_000;
  const bucket = Math.floor(now / windowMs);
  const passengerHash = createHash("sha256").update(passengerId).digest("hex").slice(0, 32);
  const [passenger, global] = await Promise.all([
    db.driverRateLimit.upsert({
      where: { key: `offstage-quote:passenger:${passengerHash}:${bucket}` },
      create: { key: `offstage-quote:passenger:${passengerHash}:${bucket}`, expiresAt: new Date(now + windowMs) },
      update: { count: { increment: 1 } },
    }),
    db.driverRateLimit.upsert({
      where: { key: `offstage-quote:global:${bucket}` },
      create: { key: `offstage-quote:global:${bucket}`, expiresAt: new Date(now + windowMs) },
      update: { count: { increment: 1 } },
    }),
  ]);
  if (global.count === 1) {
    await db.driverRateLimit.deleteMany({
      where: { key: { startsWith: "offstage-quote:" }, expiresAt: { lt: new Date(now - windowMs) } },
    }).catch(() => undefined);
  }
  return passenger.count > limits.passengerPerMinute || global.count > limits.globalPerMinute ? "limited" : "ok";
}
