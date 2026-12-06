import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A quote token lets the passenger see the exact amount before checkout and
 * then book that same amount without paying for a second pair of Amazon
 * Location calls. It carries only the trusted result of the quote (stage,
 * coordinate and road distance); the fare is always recomputed on the server
 * from the current approved stage fare, so a token can never set a price.
 */
export type OffstageQuoteClaims = {
  v: 1;
  routeId: string;
  tripId: string;
  direction: "FROM_TERMINUS" | "TO_TERMINUS";
  journeyStageId: string;
  nearestStageId: string;
  latitude: number;
  longitude: number;
  distanceMeters: number;
  expiresAt: number;
};

export const OFFSTAGE_QUOTE_TTL_SECONDS = 10 * 60;

function quoteSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error("Off-stage quotes need a configured session secret.");
  return secret;
}

function signature(payload: string): string {
  return createHmac("sha256", quoteSecret()).update(`mireli-offstage-quote:${payload}`).digest("base64url");
}

function isClaims(value: unknown): value is OffstageQuoteClaims {
  if (!value || typeof value !== "object") return false;
  const claims = value as Record<string, unknown>;
  return claims.v === 1 &&
    typeof claims.routeId === "string" && claims.routeId.length > 0 &&
    typeof claims.tripId === "string" && claims.tripId.length > 0 &&
    (claims.direction === "FROM_TERMINUS" || claims.direction === "TO_TERMINUS") &&
    typeof claims.journeyStageId === "string" && claims.journeyStageId.length > 0 &&
    typeof claims.nearestStageId === "string" && claims.nearestStageId.length > 0 &&
    typeof claims.latitude === "number" && Number.isFinite(claims.latitude) &&
    typeof claims.longitude === "number" && Number.isFinite(claims.longitude) &&
    typeof claims.distanceMeters === "number" && Number.isSafeInteger(claims.distanceMeters) &&
    // 0 is a valid distance: the stage-fare fallback after a routing timeout.
    claims.distanceMeters >= 0 &&
    typeof claims.expiresAt === "number" && Number.isSafeInteger(claims.expiresAt);
}

export function signOffstageQuote(
  claims: Omit<OffstageQuoteClaims, "v" | "expiresAt">,
  expiresAt = Math.floor(Date.now() / 1000) + OFFSTAGE_QUOTE_TTL_SECONDS,
): string {
  const payload = Buffer.from(JSON.stringify({ v: 1, ...claims, expiresAt }), "utf8").toString("base64url");
  return `${payload}.${signature(payload)}`;
}

export function verifyOffstageQuote(token: string, now = Date.now()): OffstageQuoteClaims | null {
  if (typeof token !== "string" || token.length < 16 || token.length > 2048) return null;
  const [payload, provided] = token.split(".");
  if (!payload || !provided) return null;
  let expected: string;
  try {
    expected = signature(payload);
  } catch {
    return null;
  }
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (providedBytes.length !== expectedBytes.length || !timingSafeEqual(providedBytes, expectedBytes)) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!isClaims(claims)) return null;
  if (claims.expiresAt * 1000 <= now) return null;
  return claims;
}
