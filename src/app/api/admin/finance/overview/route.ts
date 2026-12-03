import { requireReviewer } from "@/lib/driver/review";
import { financeOverview, financeReconciliation } from "@/lib/finance/reports";
import { financeError, financeJsonResponse } from "@/lib/finance/http";

export const runtime = "nodejs";

/** Money overview and reconciliation for finance reviewers. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const view = new URL(req.url).searchParams.get("view");
    return financeJsonResponse(view === "reconciliation" ? await financeReconciliation() : await financeOverview());
  } catch (error) {
    return financeError(error);
  }
}
