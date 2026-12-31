import { requireReviewer } from "@/lib/driver/review";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";
import { listAdminServiceRequests, quoteServiceRequest } from "@/lib/bespoke/requests";

export const runtime = "nodejs";

/** Bespoke service requests (events, tours, business, partners, intercity, delivery). */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const service = new URL(req.url).searchParams.get("service") ?? undefined;
    return financeJsonResponse({ requests: await listAdminServiceRequests(service) });
  } catch (error) {
    return financeError(error);
  }
}

/** Quote a submitted request. */
export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const actor = { id: session.id, name: session.identifier || session.name };
    const body = await financeJson(req);
    if (body.action !== "quote") throw new DriverError(400, "INVALID_ACTION", "Unknown service request action.");
    const id = typeof body.id === "string" ? body.id : "";
    if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new DriverError(400, "INVALID_REQUEST", "Request id is invalid.");
    const quotedMinor = typeof body.quotedMinor === "number"
      ? body.quotedMinor
      : Math.round(Number(body.quotedAmount) * 100);
    return financeJsonResponse({
      request: await quoteServiceRequest({ id, quotedMinor, quoteNote: body.quoteNote, actor }),
    });
  } catch (error) {
    return financeError(error);
  }
}
