/**
 * Mireli Hire tariff administration.
 *
 * A Hire tariff is a versioned FareRule (service "hire"): draft -> approved ->
 * active. Only an approved, active Hire tariff can price a hire, and only an
 * implemented service can be approved/enabled in the catalogue. This mirrors
 * the City Ride tariff workflow so finance runs one process for every service.
 */
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { validateHireTariff, type HireTariff } from "./pricing";
import { lockCityRideRules } from "@/lib/city-rides/row-lock";

export const HIRE_RULE_SERVICE = "hire";

type Actor = { id: string; name: string };

export type HireRuleView = {
  id: string;
  service: string;
  version: number;
  status: string;
  active: boolean;
  parameters: HireTariff;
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

type HireRuleRow = {
  id: string; service: string; version: number; status: string; active: boolean;
  parametersJson: string; currency: string; createdBy: string;
  approvedBy: string | null; approvedAt: Date | null;
  activatedBy: string | null; activatedAt: Date | null;
  note: string | null; createdAt: Date;
};

function serializeRule(rule: HireRuleRow): HireRuleView {
  return {
    id: rule.id,
    service: rule.service,
    version: rule.version,
    status: rule.status,
    active: rule.active,
    parameters: validateHireTariff(JSON.parse(rule.parametersJson)),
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

export async function listHireRules(): Promise<HireRuleView[]> {
  const rules = await db.fareRule.findMany({
    where: { service: HIRE_RULE_SERVICE },
    orderBy: { version: "desc" },
  });
  // Defensive: only Hire rules belong here, and a row whose stored tariff no
  // longer validates must not break the whole pricing page.
  return rules
    .filter((rule) => rule.service === HIRE_RULE_SERVICE)
    .flatMap((rule) => {
      try {
        return [serializeRule(rule)];
      } catch {
        return [];
      }
    });
}

export async function getActiveHireRule() {
  return db.fareRule.findFirst({
    where: { service: HIRE_RULE_SERVICE, status: "approved", active: true },
    orderBy: { version: "desc" },
  });
}

/** Create a draft Hire tariff. Nothing can be quoted from it until approved + active. */
export async function createHireDraftRule(input: {
  parameters: unknown;
  note?: string;
  actor: Actor;
}): Promise<HireRuleView> {
  const tariff = validateHireTariff(input.parameters);
  const note = typeof input.note === "string" && input.note.trim() ? text(input.note, "Note", 1, 500) : null;
  const created = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const latest = await tx.fareRule.findFirst({
      where: { service: HIRE_RULE_SERVICE },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    return tx.fareRule.create({
      data: {
        service: HIRE_RULE_SERVICE,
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
    action: "pricing.hire.draft",
    entity: "fare_rule",
    entityId: created.id,
    metadata: { version: created.version, parameters: tariff },
  });
  return serializeRule(created);
}

export async function approveHireRule(ruleId: string, actor: Actor): Promise<HireRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== HIRE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Hire tariff not found.");
    }
    if (rule.status !== "draft") {
      throw new DriverError(409, "RULE_NOT_DRAFT", "Only a draft Hire tariff can be approved.");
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
    action: "pricing.hire.approve",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function activateHireRule(ruleId: string, actor: Actor): Promise<HireRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== HIRE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Hire tariff not found.");
    }
    if (rule.status !== "approved") {
      throw new DriverError(409, "RULE_NOT_APPROVED", "A Hire tariff must be approved before it can go live.");
    }
    await tx.fareRule.updateMany({
      where: { service: HIRE_RULE_SERVICE, active: true, id: { not: rule.id } },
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
    action: "pricing.hire.activate",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function disableHireRule(ruleId: string, actor: Actor): Promise<HireRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== HIRE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Hire tariff not found.");
    }
    if (!rule.active) throw new DriverError(409, "RULE_NOT_ACTIVE", "This Hire tariff is not live.");
    return tx.fareRule.update({ where: { id: rule.id }, data: { active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.hire.disable",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}

export async function retireHireRule(ruleId: string, actor: Actor): Promise<HireRuleView> {
  const updated = await db.$transaction(async (tx) => {
    await lockCityRideRules(tx);
    const rule = await tx.fareRule.findUnique({ where: { id: ruleId } });
    if (!rule || rule.service !== HIRE_RULE_SERVICE) {
      throw new DriverError(404, "RULE_NOT_FOUND", "Hire tariff not found.");
    }
    if (rule.status === "retired") throw new DriverError(409, "RULE_ALREADY_RETIRED", "This Hire tariff is already retired.");
    return tx.fareRule.update({ where: { id: rule.id }, data: { status: "retired", active: false } });
  });
  await audit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: "finance",
    action: "pricing.hire.retire",
    entity: "fare_rule",
    entityId: updated.id,
    metadata: { version: updated.version },
  });
  return serializeRule(updated);
}
