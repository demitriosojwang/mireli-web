import { db } from "@/lib/db";
import { requireReviewer } from "@/lib/driver/review";
import { financeError } from "@/lib/finance/http";
import { DriverError } from "@/lib/driver/errors";

export const runtime = "nodejs";

function csv(rows: (string | number | null)[][]): string {
  return rows
    .map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
}

/** Finance exports for the accountant. Read-only, bounded and audited by the
 *  admin session that requests it. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const url = new URL(req.url);
    const type = url.searchParams.get("type") ?? "withdrawals";
    if (type === "withdrawals") {
      const rows = await db.withdrawal.findMany({
        orderBy: { requestedAt: "desc" },
        take: 5000,
        include: { driver: { select: { name: true, plate: true } } },
      });
      const body = csv([
        ["reference", "kind", "driver", "plate", "amount_kes", "fee_kes", "received_kes", "status", "requested_at", "settled_at", "failure_reason"],
        ...rows.map((row) => [
          row.reference,
          row.kind,
          row.driver?.name ?? "",
          row.driver?.plate ?? "",
          (row.amountMinor / 100).toFixed(2),
          (row.feeMinor / 100).toFixed(2),
          (row.receivedMinor / 100).toFixed(2),
          row.status,
          row.requestedAt.toISOString(),
          row.settledAt?.toISOString() ?? "",
          row.failureReason ?? "",
        ]),
      ]);
      return new Response(body, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="mireli-withdrawals.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    if (type === "journal") {
      const rows = await db.journalEntry.findMany({
        orderBy: { occurredAt: "desc" },
        take: 5000,
        include: { postings: { include: { account: { select: { name: true } } } } },
      });
      const body = csv([
        ["reference", "kind", "occurred_at", "description", "account", "driver_id", "direction", "amount_kes"],
        ...rows.flatMap((entry) =>
          entry.postings.map((posting) => [
            entry.reference,
            entry.kind,
            entry.occurredAt.toISOString(),
            entry.description,
            posting.account.name,
            posting.driverId ?? "",
            posting.direction,
            (posting.amountMinor / 100).toFixed(2),
          ]),
        ),
      ]);
      return new Response(body, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="mireli-ledger.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    if (type === "settlements") {
      const rows = await db.settlement.findMany({
        orderBy: { period: "desc" },
        include: { distributions: true },
      });
      const body = csv([
        ["period", "status", "collected_kes", "driver_earnings_kes", "commission_kes", "fees_kes", "payouts_kes", "refunds_kes", "expenses_kes", "distributable_kes", "provider_verified", "closed_at"],
        ...rows.map((row) => [
          row.period,
          row.status,
          (row.collectedMinor / 100).toFixed(2),
          (row.driverEarningsMinor / 100).toFixed(2),
          (row.commissionMinor / 100).toFixed(2),
          (row.feesMinor / 100).toFixed(2),
          (row.payoutsMinor / 100).toFixed(2),
          (row.refundsMinor / 100).toFixed(2),
          (row.operatingExpensesMinor / 100).toFixed(2),
          (row.distributableMinor / 100).toFixed(2),
          row.providerFundsVerified ? "yes" : "no",
          row.closedAt?.toISOString() ?? "",
        ]),
      ]);
      return new Response(body, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="mireli-settlements.csv"',
          "Cache-Control": "no-store",
        },
      });
    }
    throw new DriverError(400, "INVALID_EXPORT", "Choose withdrawals, journal or settlements.");
  } catch (error) {
    return financeError(error);
  }
}
