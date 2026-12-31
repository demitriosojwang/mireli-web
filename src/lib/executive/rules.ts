/**
 * Mireli Executive tariff administration.
 *
 * Executive is a premium transfer: the same per-kilometre fare engine as City
 * Ride, on its own approved, active FareRule (service "executive"). It never
 * borrows the City Ride rate. A draft or retired Executive tariff prices
 * nothing, so the quote returns TARIFF_UNAVAILABLE until finance approves and
 * activates one — mirroring the City Ride and Hire workflows.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { validateCityRideTariff, type CityRideTariff } from "@/lib/city-ride-pricing";
import { lockCityRideRules } from "@/lib/city-rides/row-lock";

export const EXECUTIVE_RULE_SERVICE = "executive";

type Actor = { id: string; name: string };

export type ExecutiveRuleView = {
  id: string;
  service: string;
  version: number;
  status: string;
  active: boolean;
  parameters: CityRideTariff;
  parametersJson: string;
  currency: string;
  createdBy: string;
  approvedBy: string | null;
  approvedAt: string | null;
  activatedBy: string | null;
  activatedAt: string | null;
  note: string | null;
  createdAt: string;
};

type ExecutiveRuleRow = {
  id: string; service: string; version: number; status: string; active: boolean;
  parametersJson: string; currency: string; createdBy: string;
  approvedBy: string | null; approvedAt: Date | null;
  activatedBy: string | null; activatedAt: Date | null;
  note: string | null; createdAt: Date;
};

function serializeRule(rule: ExecutiveRuleRow): ExecutiveRuleView {
  return {
    id: rule.id,
    service: rule.service,
    version: rule.version,
    status: rule.status,
    active: rule.active,
    parameters: validateCityRideTariff(JSON.parse(rule.parametersJson)),
    parametersJson: rule.parametersJson,
    currency: rule.currency,
    createdBy: rule.createdBy,
    approvedBy: rule.approvedBy,
    approvedAt: rule.approvedAt?.toISOString() ?? null,
    activatedBy: rule.activatedBy,
    activatedAt: rule.activatedAt?.toISOString() ?? null,
    note: rule.note,
    createdAt: rule.createdAt.toISOString(),
  };
}

export async function listExecutiveRules(): Promise<ExecutiveRuleView[]> {
  const rules = await db.fareRule.findMany({
    where: { service: EXECUTIVE_RULE_SERVICE },
    orderBy: { version: "desc" },
  });
  // Defensive: only Executive rules belong here, and a row whose stored tariff
  // no longer validates must not break the whole pricing page.
  return rules
    .filter((rule) => rule.service === EXECUTIVE_RULE_SERVICE)
    .flatMap((rule) => {
      try {
        return [serializeRule(rule)];
      } catch {
        return [];
      }
    });
}

export async function getActiveExecutiveRule() {
  return db.fareRule.findFirst({
    where: { service: EXECUTIVE_RULE_SERVICE, status: "approved", active: true },
    orderBy: { version: "desc" },
  });
}

/** Create a draft Executive tariff. Nothing can be quoted from it until approved + active. */
export async function createExecutiveDraftRule(input: {
  parameters: unknown;
  note?: string;
  actor: Actor;
}): Promise<ExecutiveRuleView> {
  const tariff = validateCityRideTariff(input.parameters);
  const note = typeof input.note === "string" && input.note.trim() ? text(input.note, "Note", 1, 500) : null;
  const created = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const latest = await tx.fareRule.findFirst({
      where: { service: EXECUTIVE_RULE_SERVICE },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    return tx.fareRule.create({
      data: {
        service: EXECUTIVE_RULE_SERVICE,
        version: (latest?.version ?? 0) + 1,
        status: "draft",
        active: false,
        parametersJson: JSON.stringify(tariff),
        currency: "KES",
        createdBy: input.actor.name,
        note,
      },
    });
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.name,
    actorRole: "finance",
    action: "pricing.executive.draft",
    entity: "fare_rule",
    entityId: created.id,
    metadata: { version: created.version, parameters: tariff },
  });
  return serializeRule(created);
}

export async function approveExecutiveRule(ruleId: string, actor: Actor): Promise<ExecutiveRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== EXECUTIVE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Executive tariff not found.");
    }
    if (rule.status !== "draft") {
      throw new DriverError(409, "RULE_NOT_DRAFT", "Only a draft Executive tariff can be approved.");
    }
    return tx.fareRule.update({
      where: { id: rule.id },
      data: { status: "approved", approvedBy: actor.name, approvedAt: new Date() },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.executive.approve",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function activateExecutiveRule(ruleId: string, actor: Actor): Promise<ExecutiveRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== EXECUTIVE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Executive tariff not found.");
    }
    if (rule.status !== "approved") {
      throw new DriverError(409, "RULE_NOT_APPROVED", "An Executive tariff must be approved before it can go live.");
    }
    await tx.fareRule.updateMany({
      where: { service: EXECUTIVE_RULE_SERVICE, active: true, id: { not: rule.id } },
      data: { active: false },
    });
    return tx.fareRule.update({
      where: { id: rule.id },
      data: { active: true, activatedBy: actor.name, activatedAt: new Date() },
    });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.executive.activate",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function disableExecutiveRule(ruleId: string, actor: Actor): Promise<ExecutiveRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== EXECUTIVE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Executive tariff not found.");
    }
    if (!rule.active) throw new DriverError(409, "RULE_NOT_ACTIVE", "This Executive tariff is not live.");
    return tx.fareRule.update({ where: { id: rule.id }, data: { active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.executive.disable",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function retireExecutiveRule(ruleId: string, actor: Actor): Promise<ExecutiveRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== EXECUTIVE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Executive tariff not found.");
    }
    if (rule.status === "retired") throw new DriverError(409, "RULE_ALREADY_RETIRED", "This Executive tariff is already retired.");
    return tx.fareRule.update({ where: { id: rule.id }, data: { status: "retired", active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.executive.retire",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}
