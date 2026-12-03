import { db } from "@/lib/db";
import { requireReviewer } from "@/lib/driver/review";
import { createCommissionPolicy } from "@/lib/finance/commission";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";

export const runtime = "nodejs";

/** Commission policies. Historical policies are never edited. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const policies = await db.commissionPolicy.findMany({
      orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
      take: 100,
    });
    return financeJsonResponse({ policies });
  } catch (error) {
    return financeError(error);
  }
}

export async function POST(req: Request) {
  try {
    const actor = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    const result = await db.$transaction((tx) =>
      createCommissionPolicy(tx, body, { id: actor.id, name: actor.name }),
    );
    return financeJsonResponse(result);
  } catch (error) {
    return financeError(error);
  }
}
