import { DriverError } from "@/lib/driver/errors";
import { readBoundedBody } from "@/lib/http-body";

/** Finance endpoints never leak provider or database detail. */
export function financeError(error: unknown): Response {
  if (error instanceof DriverError) {
    return Response.json(
      { error: error.message, code: error.code },
      { status: error.status, headers: { "Cache-Control": "no-store" } },
    );
  }
  console.error("finance route failed", error instanceof Error ? error.message : "unknown error");
  return Response.json(
    { error: "The finance service is temporarily unavailable.", code: "SERVICE_UNAVAILABLE" },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

export async function financeJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = JSON.parse((await readBoundedBody(req, 16_384)).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new DriverError(400, "INVALID_JSON", "Invalid request body.");
  }
}

export function financeJsonResponse(payload: unknown): Response {
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}
