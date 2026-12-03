import { db } from "@/lib/db";
import { requireReviewer } from "@/lib/driver/review";
import { DriverError, integer, text } from "@/lib/driver/errors";
import { financeError, financeJson, financeJsonResponse } from "@/lib/finance/http";
import { founderShares } from "@/lib/finance/settlement";
import { MAX_MINOR } from "@/lib/finance/money";

export const runtime = "nodejs";

/** Withdrawal policy, the emergency pause and the founder distribution policy. */
export async function GET(req: Request) {
  try {
    await requireReviewer(req, "finance");
    const config = await db.platformConfig.findUnique({
      where: { id: "main" },
      select: {
        driverWalletEnabled: true,
        payoutsPaused: true,
        withdrawalMinMinor: true,
        withdrawalMaxMinor: true,
        withdrawalFeeMinor: true,
        withdrawalDailyLimitMinor: true,
        withdrawalDailyCount: true,
        founderSharesJson: true,
        settlementDay: true,
        commissionRate: true,
        adminEmails: true,
      },
    });
    if (!config) throw new DriverError(503, "PLATFORM_NOT_CONFIGURED", "Platform configuration is missing.");
    return financeJsonResponse({
      controls: {
        driverWalletEnabled: config.driverWalletEnabled,
        payoutsPaused: config.payoutsPaused,
        withdrawalMinMinor: config.withdrawalMinMinor,
        withdrawalMaxMinor: config.withdrawalMaxMinor,
        withdrawalFeeMinor: config.withdrawalFeeMinor,
        withdrawalDailyLimitMinor: config.withdrawalDailyLimitMinor,
        withdrawalDailyCount: config.withdrawalDailyCount,
        settlementDay: config.settlementDay,
        founderShares: founderShares(config.founderSharesJson),
        legacyCommissionRate: config.commissionRate,
        administrators: (() => {
          try {
            return JSON.parse(config.adminEmails) as string[];
          } catch {
            return [];
          }
        })(),
      },
    });
  } catch (error) {
    return financeError(error);
  }
}

export async function POST(req: Request) {
  try {
    const session = await requireReviewer(req, "finance");
    const body = await financeJson(req);
    const data: Record<string, unknown> = {};

    if (typeof body.payoutsPaused === "boolean") data.payoutsPaused = body.payoutsPaused;
    if (typeof body.driverWalletEnabled === "boolean") data.driverWalletEnabled = body.driverWalletEnabled;
    if (body.withdrawalMinMinor !== undefined) {
      data.withdrawalMinMinor = integer(body.withdrawalMinMinor, "Minimum withdrawal", 100, MAX_MINOR);
    }
    if (body.withdrawalMaxMinor !== undefined) {
      data.withdrawalMaxMinor = integer(body.withdrawalMaxMinor, "Maximum withdrawal", 100, MAX_MINOR);
    }
    if (body.withdrawalFeeMinor !== undefined) {
      data.withdrawalFeeMinor = integer(body.withdrawalFeeMinor, "Withdrawal fee", 0, MAX_MINOR);
    }
    if (body.withdrawalDailyLimitMinor !== undefined) {
      data.withdrawalDailyLimitMinor = integer(body.withdrawalDailyLimitMinor, "Daily limit", 100, MAX_MINOR);
    }
    if (body.withdrawalDailyCount !== undefined) {
      data.withdrawalDailyCount = integer(body.withdrawalDailyCount, "Daily count", 1, 20);
    }
    if (body.settlementDay !== undefined) data.settlementDay = integer(body.settlementDay, "Settlement day", 1, 28);
    if (body.founderShares !== undefined) {
      if (!Array.isArray(body.founderShares)) {
        throw new DriverError(400, "INVALID_INPUT", "Founder shares must be a list.");
      }
      const shares = body.founderShares.map((row) => {
        const record = (row ?? {}) as Record<string, unknown>;
        return { name: text(record.name, "Founder name", 2, 80), shareBps: integer(record.shareBps, "Share", 0, 10000) };
      });
      // Validate through the same policy reader the settlement uses.
      founderShares(JSON.stringify(shares));
      data.founderSharesJson = JSON.stringify(shares);
    }
    if (body.payoutReason !== undefined) text(body.payoutReason, "Reason", 5, 300);

    if (!Object.keys(data).length) throw new DriverError(400, "INVALID_INPUT", "No finance control was changed.");
    if (data.withdrawalMinMinor !== undefined || data.withdrawalMaxMinor !== undefined) {
      const current = await db.platformConfig.findUnique({
        where: { id: "main" },
        select: { withdrawalMinMinor: true, withdrawalMaxMinor: true },
      });
      const min = (data.withdrawalMinMinor as number | undefined) ?? current?.withdrawalMinMinor ?? 0;
      const max = (data.withdrawalMaxMinor as number | undefined) ?? current?.withdrawalMaxMinor ?? 0;
      if (min > max) throw new DriverError(400, "INVALID_INPUT", "The minimum withdrawal exceeds the maximum.");
    }
    if (data.withdrawalFeeMinor !== undefined && data.withdrawalMinMinor !== undefined &&
        (data.withdrawalFeeMinor as number) >= (data.withdrawalMinMinor as number)) {
      throw new DriverError(400, "INVALID_INPUT", "The withdrawal fee must be lower than the minimum withdrawal.");
    }

    const updated = await db.platformConfig.update({ where: { id: "main" }, data });
    await db.auditLog.create({
      data: {
        actorId: session.id,
        actorName: session.name,
        actorRole: "finance",
        action: "finance.controls_updated",
        entity: "platform_config",
        entityId: "main",
        metadata: JSON.stringify({ changed: Object.keys(data), reason: body.payoutReason ?? null }),
      },
    });
    return financeJsonResponse({
      ok: true,
      controls: {
        payoutsPaused: updated.payoutsPaused,
        driverWalletEnabled: updated.driverWalletEnabled,
        withdrawalMinMinor: updated.withdrawalMinMinor,
        withdrawalMaxMinor: updated.withdrawalMaxMinor,
        withdrawalFeeMinor: updated.withdrawalFeeMinor,
        withdrawalDailyLimitMinor: updated.withdrawalDailyLimitMinor,
        withdrawalDailyCount: updated.withdrawalDailyCount,
        settlementDay: updated.settlementDay,
      },
    });
  } catch (error) {
    return financeError(error);
  }
}
