/**
 * The commission engine.
 *
 * A policy is resolved once, at trip completion, from the policies that were
 * effective at that instant. The resolved policy (including its id and rate)
 * is copied onto the booking's earnings allocation, so changing a rate later
 * never rewrites a historical earning.
 *
 * Policies support percentage and fixed amounts, driver-specific contracts,
 * vehicle categories (shared / charter), promotional windows and explicit
 * effective dates. Only administrators can create them, and a policy change
 * can never be backdated.
 */
import { Prisma } from "@prisma/client";
import { DriverError, integer, text } from "@/lib/driver/errors";
import { MAX_MINOR, assertMinor } from "./money";

/** NTSA cap: Mireli's commission may never exceed 18% of the commission base. */
export const MAX_COMMISSION_BPS = 1800;

export type VehicleCategory = "shared" | "charter";

export type ResolvedPolicy = {
  id: string | null;
  name: string;
  kind: "percentage" | "fixed";
  rateBps: number;
  fixedAmountMinor: number;
  driverId: string | null;
  vehicleCategory: string | null;
  promotional: boolean;
  effectiveFrom: Date;
  snapshot: string;
};

type Client = Prisma.TransactionClient;

type PolicyRow = {
  id: string;
  name: string;
  kind: string;
  rateBps: number;
  fixedAmountMinor: number;
  driverId: string | null;
  vehicleCategory: string | null;
  promotional: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
};

function toResolved(row: PolicyRow): ResolvedPolicy {
  const kind = row.kind === "fixed" ? "fixed" : "percentage";
  return {
    id: row.id,
    name: row.name,
    kind,
    rateBps: row.rateBps,
    fixedAmountMinor: row.fixedAmountMinor,
    driverId: row.driverId,
    vehicleCategory: row.vehicleCategory,
    promotional: row.promotional,
    effectiveFrom: row.effectiveFrom,
    snapshot: JSON.stringify({
      id: row.id,
      name: row.name,
      kind,
      rateBps: row.rateBps,
      fixedAmountMinor: row.fixedAmountMinor,
      driverId: row.driverId,
      vehicleCategory: row.vehicleCategory,
      promotional: row.promotional,
      effectiveFrom: row.effectiveFrom.toISOString(),
      effectiveTo: row.effectiveTo?.toISOString() ?? null,
    }),
  };
}

/** Policies that could apply to this driver at this instant. */
export async function loadApplicablePolicies(tx: Client, driverId: string, at: Date): Promise<ResolvedPolicy[]> {
  const rows = await tx.commissionPolicy.findMany({
    where: {
      supersededAt: null,
      effectiveFrom: { lte: at },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
      AND: [{ OR: [{ driverId: null }, { driverId }] }],
    },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
    take: 200,
  });
  return rows.map(toResolved);
}

/** Deterministic precedence: contract over category over promotion over the
 *  global default, then the most recently effective policy. */
export function pickPolicy(policies: ResolvedPolicy[], category: VehicleCategory): ResolvedPolicy | null {
  const scored = policies
    .filter((policy) => !policy.vehicleCategory || policy.vehicleCategory === category)
    .map((policy, index) => ({
      policy,
      index,
      score:
        (policy.driverId ? 6 : 0) +
        (policy.vehicleCategory === category ? 3 : 0) +
        (policy.promotional && !policy.driverId && !policy.vehicleCategory ? 1 : 0),
    }))
    .sort((a, b) =>
      b.score - a.score ||
      b.policy.effectiveFrom.getTime() - a.policy.effectiveFrom.getTime() ||
      a.index - b.index,
    );
  return scored[0]?.policy ?? null;
}

/** Fallback used only when no policy has ever been configured: the legacy
 *  platform commission rate applies to charter fares, shared bookings pay the
 *  per-seat booking fee instead. */
export function configFallbackPolicy(commissionRate: number): ResolvedPolicy {
  const rateBps = Math.max(0, Math.min(MAX_COMMISSION_BPS, Math.round(commissionRate * 10000)));
  return {
    id: null,
    name: "Platform configuration",
    kind: "percentage",
    rateBps,
    fixedAmountMinor: 0,
    driverId: null,
    vehicleCategory: "charter",
    promotional: false,
    effectiveFrom: new Date(0),
    snapshot: JSON.stringify({ source: "platform_config", rateBps }),
  };
}

export async function resolveCommissionPolicy(
  tx: Client,
  params: { driverId: string; category: VehicleCategory; at: Date },
): Promise<ResolvedPolicy> {
  const policies = await loadApplicablePolicies(tx, params.driverId, params.at);
  const picked = pickPolicy(policies, params.category);
  if (picked) return picked;
  const config = await tx.platformConfig.findUnique({ where: { id: "main" }, select: { commissionRate: true } });
  return configFallbackPolicy(config?.commissionRate ?? 0.1);
}

export type Allocation = {
  /** What Mireli keeps: commission + platform fee. */
  platformShareMinor: number;
  commissionMinor: number;
  platformFeeMinor: number;
  netMinor: number;
  rateBps: number;
};

/**
 * The single allocation rule. The surcharge passes to the driver in full and
 * is never part of the commission base. The platform fee is recorded
 * separately; a charter's percentage share already includes it.
 *
 * Invariant: fareMinor === platformFeeMinor + commissionMinor + netMinor.
 */
export function computeAllocation(params: {
  fareMinor: number;
  surchargeMinor: number;
  platformFeeMinor: number;
  vatMinor?: number;
  commissionExempt?: boolean;
  isCharter: boolean;
  policy: ResolvedPolicy;
}): Allocation {
  const fareMinor = assertMinor(params.fareMinor, "Fare");
  const vatMinor = assertMinor(params.vatMinor ?? 0, "VAT", 0, fareMinor);
  const fareAfterVatMinor = fareMinor - vatMinor;
  const surchargeMinor = assertMinor(params.surchargeMinor, "Surcharge", 0, fareAfterVatMinor);
  const platformFeeMinor = assertMinor(params.platformFeeMinor, "Platform fee", 0, fareAfterVatMinor);
  if (surchargeMinor + platformFeeMinor > fareAfterVatMinor) {
    throw new DriverError(409, "INVALID_LEDGER", "Charges exceed the collected fare.");
  }
  const baseMinor = fareAfterVatMinor - surchargeMinor;
  const policyTake =
    params.commissionExempt ? 0 : params.policy.kind === "fixed"
      ? assertMinor(params.policy.fixedAmountMinor, "Fixed commission")
      : Math.round((baseMinor * params.policy.rateBps) / 10000);
  if (!Number.isSafeInteger(policyTake) || policyTake < 0) {
    throw new DriverError(409, "INVALID_LEDGER", "Commission could not be calculated exactly.");
  }
  // Shared bookings pay the per-seat fee plus any explicit commission policy;
  // a charter's percentage/fixed share already includes its embedded fee line.
  const platformShareMinor = params.isCharter ? policyTake : platformFeeMinor + policyTake;
  const commissionMinor = platformShareMinor - platformFeeMinor;
  if (commissionMinor < 0) {
    throw new DriverError(409, "INVALID_LEDGER", "Charter fare is too low to include Mireli's fee within the platform share.");
  }
  const netMinor = fareAfterVatMinor - platformShareMinor;
  if (netMinor < 0) throw new DriverError(409, "INVALID_LEDGER", "Commission exceeds the fare.");
  if (fareAfterVatMinor !== platformFeeMinor + commissionMinor + netMinor) {
    throw new DriverError(409, "INVALID_LEDGER", "The allocation does not add back to the fare.");
  }
  return {
    platformShareMinor,
    commissionMinor,
    platformFeeMinor,
    netMinor,
    rateBps: params.policy.rateBps,
  };
}

/** Administrator-only policy creation. Never edits an existing policy. */
export async function createCommissionPolicy(
  tx: Client,
  body: Record<string, unknown>,
  actor: { id: string; name: string },
): Promise<{ policy: PolicyRow }> {
  const name = text(body.name, "Policy name", 3, 80);
  if (body.kind !== "percentage" && body.kind !== "fixed") {
    throw new DriverError(400, "INVALID_POLICY", "Choose a percentage or fixed commission.");
  }
  const kind = body.kind;
  const rateBps = integer(body.rateBps ?? 0, "Commission rate", 0, MAX_COMMISSION_BPS);
  const fixedAmountMinor = integer(body.fixedAmountMinor ?? 0, "Fixed commission", 0, MAX_MINOR);
  if (kind === "percentage" && rateBps < 1) throw new DriverError(400, "INVALID_POLICY", "A percentage policy needs a rate above zero.");
  if (kind === "fixed" && fixedAmountMinor < 1) throw new DriverError(400, "INVALID_POLICY", "A fixed policy needs an amount above zero.");
  const driverId = body.driverId == null || body.driverId === "" ? null : text(body.driverId, "Driver", 4, 80);
  if (driverId) {
    const driver = await tx.driver.findUnique({ where: { id: driverId }, select: { id: true } });
    if (!driver) throw new DriverError(404, "NOT_FOUND", "Driver not found.");
  }
  const vehicleCategory =
    body.vehicleCategory == null || body.vehicleCategory === ""
      ? null
      : text(body.vehicleCategory, "Vehicle category", 6, 20);
  if (vehicleCategory && vehicleCategory !== "shared" && vehicleCategory !== "charter") {
    throw new DriverError(400, "INVALID_POLICY", "Choose the shared or charter category.");
  }
  const effectiveFrom = body.effectiveFrom ? new Date(String(body.effectiveFrom)) : new Date();
  if (!Number.isFinite(effectiveFrom.getTime()) || effectiveFrom.getTime() < Date.now() - 60_000) {
    throw new DriverError(400, "INVALID_POLICY", "A commission change cannot take effect in the past.");
  }
  const effectiveTo = body.effectiveTo ? new Date(String(body.effectiveTo)) : null;
  if (effectiveTo && (!Number.isFinite(effectiveTo.getTime()) || effectiveTo <= effectiveFrom)) {
    throw new DriverError(400, "INVALID_POLICY", "The end date must be after the start date.");
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;

  if (typeof body.supersedeId === "string" && body.supersedeId) {
    await tx.commissionPolicy.updateMany({
      where: { id: body.supersedeId, supersededAt: null },
      data: { supersededAt: new Date(), effectiveTo: effectiveFrom },
    });
  }
  const policy = await tx.commissionPolicy.create({
    data: {
      name,
      kind,
      rateBps,
      fixedAmountMinor,
      driverId,
      vehicleCategory,
      promotional: body.promotional === true,
      effectiveFrom,
      effectiveTo,
      createdBy: actor.id,
      note,
    },
  });
  await tx.auditLog.create({
    data: {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: "finance",
      action: "finance.commission_policy_created",
      entity: "commission_policy",
      entityId: policy.id,
      metadata: JSON.stringify({ kind, rateBps, fixedAmountMinor, driverId, vehicleCategory, effectiveFrom, effectiveTo }),
    },
  });
  return { policy };
}

/** Preview used by the admin console before saving a policy. */
export function previewCommission(params: {
  fareMinor: number;
  surchargeMinor: number;
  platformFeeMinor: number;
  isCharter: boolean;
  policy: ResolvedPolicy;
}): Allocation {
  return computeAllocation(params);
}
