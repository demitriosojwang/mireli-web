import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";
import {
  activateFounderPolicy,
  approveFounderBeneficiary,
  approveFounderPolicy,
  createFounderPolicyDraft,
  disableFounderBeneficiary,
  getActiveFounderPolicy,
  listFounderBeneficiaries,
  listFounderPolicies,
  listFounderStatements,
  retireFounderPolicy,
  runMonthlyFounderSettlement,
  upsertFounderBeneficiary,
} from "@/lib/finance/founders";
import { bankPayoutReadiness, resolveBankPayoutConfig } from "@/lib/finance/bank-payout";
import { eligibleApprovers, mergeApprovers } from "@/lib/finance/approvers";
import { db } from "@/lib/db";
import {
  DEFAULT_DISBURSEMENT_DAY,
  DEFAULT_RETENTION_BPS,
  FOUNDER_DEFINITIONS,
  monthlySchedulePhase,
} from "@/lib/finance/founder-policy";

export const runtime = "nodejs";

/** Founder policies, beneficiaries, schedule and read-only statements. */
export async function GET(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const [policies, activePolicy, beneficiaries, statements, platform] = await Promise.all([
      listFounderPolicies(),
      getActiveFounderPolicy(),
      listFounderBeneficiaries(),
      listFounderStatements(),
      db.platformConfig.findUnique({ where: { id: "main" }, select: { adminEmails: true } }),
    ]);
    const approvers = eligibleApprovers(mergeApprovers(platform?.adminEmails), session.identifier);
    return financeJsonResponse({
      policies,
      activePolicy,
      beneficiaries,
      statements: statements.statements,
      founders: FOUNDER_DEFINITIONS,
      defaults: { retentionBps: DEFAULT_RETENTION_BPS, disbursementDay: DEFAULT_DISBURSEMENT_DAY },
      approvers,
      schedule: monthlySchedulePhase(new Date(), activePolicy?.disbursementDay ?? DEFAULT_DISBURSEMENT_DAY),
      gates: {
        automationSchedulerEnabled: process.env.MIRELI_FOUNDER_SETTLEMENT_AUTOMATION === "true",
        autoDisbursementsEnabled: process.env.MIRELI_FOUNDER_AUTO_DISBURSEMENTS_ENABLED === "true",
        livePayoutsEnabled: process.env.MPESA_LIVE_PAYOUTS_ENABLED === "true",
        bankPayoutsEnabled: bankPayoutReadiness(resolveBankPayoutConfig()).ready,
      },
    });
  } catch (error) {
    return financeError(error);
  }
}

/** Policy changes, beneficiary changes, and the monthly settlement run. */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const actor = { id: session.id, name: session.name, identifier: session.identifier };
    const body = await financeJson(req);
    switch (body.action) {
      case "create_policy_draft":
        return financeJsonResponse({ policy: await createFounderPolicyDraft(body, actor) });
      case "approve_policy":
        if (typeof body.id !== "string") throw new DriverError(400, "INVALID_INPUT", "Policy is required.");
        return financeJsonResponse({ policy: await approveFounderPolicy(body.id, body, actor) });
      case "activate_policy":
        if (typeof body.id !== "string") throw new DriverError(400, "INVALID_INPUT", "Policy is required.");
        return financeJsonResponse({ policy: await activateFounderPolicy(body.id, actor) });
      case "retire_policy":
        if (typeof body.id !== "string") throw new DriverError(400, "INVALID_INPUT", "Policy is required.");
        return financeJsonResponse({ policy: await retireFounderPolicy(body.id, actor) });
      case "upsert_beneficiary":
        return financeJsonResponse({ beneficiary: await upsertFounderBeneficiary(body, actor) });
      case "approve_beneficiary":
        return financeJsonResponse({ beneficiary: await approveFounderBeneficiary(body.founderKey, body, actor) });
      case "disable_beneficiary":
        return financeJsonResponse({ beneficiary: await disableFounderBeneficiary(body.founderKey, actor) });
      case "run_monthly":
        return financeJsonResponse({ run: await runMonthlyFounderSettlement({ actor }) });
      default:
        throw new DriverError(400, "INVALID_ACTION", "Unknown founder action.");
    }
  } catch (error) {
    return financeError(error);
  }
}
