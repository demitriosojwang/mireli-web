import { requireReviewer } from "@/lib/driver/review";
import {
  approveSettlement,
  closeSettlement,
  listSettlements,
  payDistribution,
  previewSettlement,
  recordOperatingExpense,
} from "@/lib/finance/settlement";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";
import { eligibleApprovers, mergeApprovers } from "@/lib/finance/approvers";
import { db } from "@/lib/db";

export const runtime = "nodejs";

/** Monthly closing history, plus a read-only preview of the next period. */
export async function GET(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const url = new URL(req.url);
    if (url.searchParams.get("view") === "preview") {
      return financeJsonResponse(await previewSettlement(url.searchParams.get("period") ?? undefined));
    }
    const [listed, platform] = await Promise.all([
      listSettlements(),
      db.platformConfig.findUnique({ where: { id: "main" }, select: { adminEmails: true } }),
    ]);
    return financeJsonResponse({
      ...listed,
      approvers: eligibleApprovers(mergeApprovers(platform?.adminEmails), session.identifier),
    });
  } catch (error) {
    return financeError(error);
  }
}

/** close | approve | distribute | expense */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const actor = { id: session.id, name: session.name, identifier: session.identifier };
    const body = await financeJson(req);
    switch (body.action) {
      case "close":
        return financeJsonResponse(await closeSettlement(body, actor));
      case "approve":
        if (typeof body.id !== "string") throw new DriverError(400, "INVALID_INPUT", "Settlement is required.");
        return financeJsonResponse(await approveSettlement(body.id, body, actor));
      case "distribute":
        if (typeof body.distributionId !== "string") {
          throw new DriverError(400, "INVALID_INPUT", "Distribution is required.");
        }
        return financeJsonResponse(await payDistribution(body.distributionId, body, actor));
      case "expense":
        return financeJsonResponse(await recordOperatingExpense(body, { id: session.id, name: session.name }));
      default:
        throw new DriverError(400, "INVALID_ACTION", "Choose close, approve, distribute or expense.");
    }
  } catch (error) {
    return financeError(error);
  }
}
