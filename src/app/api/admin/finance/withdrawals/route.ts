import { requireReviewer } from "@/lib/driver/review";
import { listWithdrawals, resolveWithdrawal } from "@/lib/finance/withdrawals";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";

export const runtime = "nodejs";

/** Withdrawals that need finance attention, plus every recent payout. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const url = new URL(req.url);
    const withdrawals = await listWithdrawals({
      status: url.searchParams.get("status"),
      driverId: url.searchParams.get("driverId"),
    });
    return financeJsonResponse({
      withdrawals: withdrawals.map((withdrawal) => ({
        id: withdrawal.id,
        reference: withdrawal.reference,
        kind: withdrawal.kind,
        driverId: withdrawal.driverId,
        driver: withdrawal.driver?.name ?? null,
        plate: withdrawal.driver?.plate ?? null,
        amountMinor: withdrawal.amountMinor,
        feeMinor: withdrawal.feeMinor,
        receivedMinor: withdrawal.receivedMinor,
        status: withdrawal.status,
        destinationMasked: withdrawal.destinationPhone.replace(/.(?=.{4})/g, "•"),
        requestedAt: withdrawal.requestedAt,
        submittedAt: withdrawal.submittedAt,
        settledAt: withdrawal.settledAt,
        failureReason: withdrawal.failureReason,
        reviewNote: withdrawal.reviewNote,
        receipt: withdrawal.attempts[0]?.receipt ?? null,
        providerReference: withdrawal.attempts[0]?.conversationId ?? null,
        attemptState: withdrawal.attempts[0]?.state ?? null,
      })),
    });
  } catch (error) {
    return financeError(error);
  }
}

/** submit | succeeded | failed | reverse — every action is audited. */
export async function POST(req: Request) {
  try {
    const actor = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    if (typeof body.id !== "string" || body.id.length < 4) {
      throw new DriverError(400, "INVALID_INPUT", "Withdrawal is required.");
    }
    const result = await resolveWithdrawal(body.id, body, { id: actor.id, name: actor.name });
    return financeJsonResponse(result);
  } catch (error) {
    return financeError(error);
  }
}
