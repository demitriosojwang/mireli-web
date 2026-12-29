import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { listServiceCatalogue, setServiceCatalogueState } from "@/lib/city-rides/service";

export const runtime = "nodejs";

/** Shared Mireli service catalogue (read). */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    return financeJsonResponse({ services: await listServiceCatalogue() });
  } catch (error) {
    return financeError(error);
  }
}

/** Approve, enable, disable or set regions for one catalogue service. */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    const service = await setServiceCatalogueState({
      key: body.key,
      action: body.action,
      regions: body.regions,
      actor: { id: session.id, name: session.identifier || session.name },
    });
    return financeJsonResponse({ service });
  } catch (error) {
    return financeError(error);
  }
}
