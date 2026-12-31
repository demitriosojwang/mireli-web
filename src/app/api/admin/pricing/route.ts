import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import {
  activateCityRideRule,
  approveCityRideRule,
  createCityRideDraftRule,
  disableCityRideRule,
  getActiveCityRideRule,
  listCityRideRules,
  listServiceCatalogue,
  retireCityRideRule,
} from "@/lib/city-rides/service";
import {
  DRAFT_CITY_RIDE_PILOT,
  calculateCityRideFare,
  formatKshMinor,
  parseCityRideTariff,
  summariseCityRideBatch,
} from "@/lib/city-ride-pricing";
import {
  activateHireRule,
  approveHireRule,
  createHireDraftRule,
  disableHireRule,
  listHireRules,
  retireHireRule,
} from "@/lib/hire/rules";
import {
  activateExecutiveRule,
  approveExecutiveRule,
  createExecutiveDraftRule,
  disableExecutiveRule,
  listExecutiveRules,
  retireExecutiveRule,
} from "@/lib/executive/rules";

export const runtime = "nodejs";

const FARE_TABLE_DISTANCES_KM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 25, 30];

/** Versioned City Ride tariffs, catalogue state and the seven-km sample. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const [rules, activeRule, catalogue, hireRules, executiveRules] = await Promise.all([
      listCityRideRules(),
      getActiveCityRideRule(),
      listServiceCatalogue(),
      listHireRules(),
      listExecutiveRules(),
    ]);
    const tariff = activeRule ? parseCityRideTariff(activeRule.parametersJson) : DRAFT_CITY_RIDE_PILOT;
    const sevenKm = calculateCityRideFare(tariff, 7_000);
    const sample = summariseCityRideBatch(sevenKm, 100);
    const fareTable = FARE_TABLE_DISTANCES_KM.map((km) => {
      const quote = calculateCityRideFare(tariff, km * 1_000);
      return {
        distanceKm: km,
        distanceChargeMinor: quote.distanceChargeMinor,
        minimumApplied: quote.minimumApplied,
        driverFareMinor: quote.driverFareMinor,
        accessFeeBeforeRoundingMinor: quote.accessFeeBeforeRoundingMinor,
        accessFeeMinor: quote.accessFeeMinor,
        totalMinor: quote.totalMinor,
      };
    });
    return financeJsonResponse({
      rules,
      hireRules,
      executiveRules,
      activeRule: activeRule ? {
        id: activeRule.id, version: activeRule.version, parametersJson: activeRule.parametersJson,
        approvedBy: activeRule.approvedBy, activatedAt: activeRule.activatedAt?.toISOString() ?? null,
      } : null,
      pilot: DRAFT_CITY_RIDE_PILOT,
      catalogue,
      preview: {
        source: activeRule ? "active_approved" : "draft_pilot_illustration",
        tariff,
        fareTable,
        sample: {
          ...sample,
          collected: formatKshMinor(sample.collectedMinor),
          driverPayable: formatKshMinor(sample.driverPayableMinor),
          grossAccessFeeRevenue: formatKshMinor(sample.grossAccessFeeRevenueMinor),
          note: "Gross access-fee revenue is not net profit. Profit is calculated after expenses, refunds, payment fees and reconciliation.",
        },
      },
    });
  } catch (error) {
    return financeError(error);
  }
}

/** Create a draft version, or approve / activate / disable / retire a version. */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    const actor = { id: session.id, name: session.identifier || session.name };
    const action = typeof body.action === "string" ? body.action : "";

    if (action === "create_draft") {
      const parameters = body.parameters && typeof body.parameters === "object" && !Array.isArray(body.parameters)
        ? body.parameters
        : {
            perKmRateMinor: body.perKmRateMinor,
            minimumDriverFareMinor: body.minimumDriverFareMinor,
            accessFeeBps: body.accessFeeBps,
            minimumAccessFeeMinor: body.minimumAccessFeeMinor,
            roundingIncrementMinor: body.roundingIncrementMinor,
          };
      try {
        const rule = await createCityRideDraftRule({
          parameters,
          note: typeof body.note === "string" ? body.note : undefined,
          actor,
        });
        return financeJsonResponse({ rule });
      } catch (error) {
        if (error instanceof RangeError) {
          return Response.json({ error: error.message, code: "INVALID_TARIFF" }, { status: 400, headers: { "Cache-Control": "no-store" } });
        }
        throw error;
      }
    }

    // Mireli Hire tariff actions (service "hire"): same lifecycle as City Ride.
    if (typeof action === "string" && action.startsWith("hire_")) {
      if (action === "hire_create_draft") {
        const parameters = body.parameters && typeof body.parameters === "object" && !Array.isArray(body.parameters)
          ? body.parameters
          : {
              hourlyRateMinor: body.hourlyRateMinor,
              minimumHours: body.minimumHours,
              includedKmPerHour: body.includedKmPerHour,
              excessKmRateMinor: body.excessKmRateMinor,
              accessFeeBps: body.accessFeeBps,
              minimumAccessFeeMinor: body.minimumAccessFeeMinor,
              roundingIncrementMinor: body.roundingIncrementMinor,
            };
        try {
          const rule = await createHireDraftRule({
            parameters,
            note: typeof body.note === "string" ? body.note : undefined,
            actor,
          });
          return financeJsonResponse({ rule });
        } catch (error) {
          if (error instanceof RangeError) {
            return Response.json({ error: error.message, code: "INVALID_TARIFF" }, { status: 400, headers: { "Cache-Control": "no-store" } });
          }
          throw error;
        }
      }
      const hireRuleId = typeof body.ruleId === "string" ? body.ruleId : "";
      if (!hireRuleId) {
        return Response.json({ error: "Choose a Hire tariff first.", code: "RULE_REQUIRED" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      if (action === "hire_approve") return financeJsonResponse({ rule: await approveHireRule(hireRuleId, actor) });
      if (action === "hire_activate") return financeJsonResponse({ rule: await activateHireRule(hireRuleId, actor) });
      if (action === "hire_disable") return financeJsonResponse({ rule: await disableHireRule(hireRuleId, actor) });
      if (action === "hire_retire") return financeJsonResponse({ rule: await retireHireRule(hireRuleId, actor) });
      return Response.json({ error: "Unknown Hire pricing action.", code: "INVALID_ACTION" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }

    // Mireli Executive tariff actions (service "executive"): same lifecycle as City Ride.
    if (typeof action === "string" && action.startsWith("executive_")) {
      if (action === "executive_create_draft") {
        const parameters = body.parameters && typeof body.parameters === "object" && !Array.isArray(body.parameters)
          ? body.parameters
          : {
              perKmRateMinor: body.perKmRateMinor,
              minimumDriverFareMinor: body.minimumDriverFareMinor,
              accessFeeBps: body.accessFeeBps,
              minimumAccessFeeMinor: body.minimumAccessFeeMinor,
              roundingIncrementMinor: body.roundingIncrementMinor,
            };
        try {
          const rule = await createExecutiveDraftRule({
            parameters,
            note: typeof body.note === "string" ? body.note : undefined,
            actor,
          });
          return financeJsonResponse({ rule });
        } catch (error) {
          if (error instanceof RangeError) {
            return Response.json({ error: error.message, code: "INVALID_TARIFF" }, { status: 400, headers: { "Cache-Control": "no-store" } });
          }
          throw error;
        }
      }
      const executiveRuleId = typeof body.ruleId === "string" ? body.ruleId : "";
      if (!executiveRuleId) {
        return Response.json({ error: "Choose an Executive tariff first.", code: "RULE_REQUIRED" }, { status: 400, headers: { "Cache-Control": "no-store" } });
      }
      if (action === "executive_approve") return financeJsonResponse({ rule: await approveExecutiveRule(executiveRuleId, actor) });
      if (action === "executive_activate") return financeJsonResponse({ rule: await activateExecutiveRule(executiveRuleId, actor) });
      if (action === "executive_disable") return financeJsonResponse({ rule: await disableExecutiveRule(executiveRuleId, actor) });
      if (action === "executive_retire") return financeJsonResponse({ rule: await retireExecutiveRule(executiveRuleId, actor) });
      return Response.json({ error: "Unknown Executive pricing action.", code: "INVALID_ACTION" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }

    const ruleId = typeof body.ruleId === "string" ? body.ruleId : "";
    if (!ruleId) {
      return Response.json({ error: "Choose a fare rule first.", code: "RULE_REQUIRED" }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    if (action === "approve") return financeJsonResponse({ rule: await approveCityRideRule(ruleId, actor) });
    if (action === "activate") return financeJsonResponse({ rule: await activateCityRideRule(ruleId, actor) });
    if (action === "disable") return financeJsonResponse({ rule: await disableCityRideRule(ruleId, actor) });
    if (action === "retire") return financeJsonResponse({ rule: await retireCityRideRule(ruleId, actor) });
    return Response.json({ error: "Unknown pricing action.", code: "INVALID_ACTION" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return financeError(error);
  }
}
