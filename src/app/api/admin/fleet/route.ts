import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJsonResponse } from "@/lib/finance/http";
import { fleetOverview } from "@/lib/fleet/overview";

export const runtime = "nodejs";

/** Mireli Fleet: operator view of drivers, vehicles, trips and earnings. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const days = Number(new URL(req.url).searchParams.get("days") ?? 30);
    const sinceDays = Number.isFinite(days) ? days : 30;
    return financeJsonResponse(await fleetOverview(sinceDays));
  } catch (error) {
    return financeError(error);
  }
}
