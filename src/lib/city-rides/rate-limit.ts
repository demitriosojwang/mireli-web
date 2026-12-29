import { createHash } from "node:crypto";
import { db } from "@/lib/db";

/** Small fixed-window rate limit backed by the existing DriverRateLimit table. */
export async function enforceCityRideRateLimit(request: Request, scope: string, max: number, windowSeconds = 60) {
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() || "unknown";
  const windowMs = windowSeconds * 1000;
  const bucket = Math.floor(Date.now() / windowMs);
  const key = createHash("sha256").update(`cityride:${scope}:${ip}:${bucket}`).digest("hex");
  try {
    const row = await db.driverRateLimit.upsert({
      where: { key },
      create: { key, count: 1, expiresAt: new Date((bucket + 2) * windowMs) },
      update: { count: { increment: 1 } },
    });
    return row.count <= max;
  } catch {
    // Fail closed when the limiter store is unavailable, so limits cannot be bypassed.
    return false;
  }
}
