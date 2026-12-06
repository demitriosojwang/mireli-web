import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getAdminSession } from "@/lib/session";
import { summarizeOffstageQuotes } from "@/lib/offstage-quote-stats";

const ALLOWED_WINDOWS = [1, 7, 30, 90] as const;
const RECENT_FAILURE_LIMIT = 25;

/**
 * Every query reads `metadata` through this guard so one malformed audit row
 * cannot break the report: the JSON cast only runs on object-shaped payloads.
 */
type CountRow = { count: number };
type CodeRow = { code: string | null; count: number };
type RecentRow = {
  code: string | null;
  mode: string | null;
  stageId: string | null;
  tripId: string | null;
  createdAt: Date;
};

/** Off-stage quote funnel: failures by code, stage-fare degrades, conversions. */
export async function GET(req: NextRequest) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const requested = Number(new URL(req.url).searchParams.get("days") || 7);
  const days = (ALLOWED_WINDOWS as readonly number[]).includes(requested) ? requested : 7;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const [okRows, failedRows, degradedRows, conversionRows, degradedConversionRows, codeRows, recentRows] =
    await Promise.all([
      db.$queryRaw<CountRow[]>`
        SELECT COUNT(*)::int AS count FROM "AuditLog"
        WHERE action = 'offstage.quote_ok' AND "createdAt" >= ${since}
      `,
      db.$queryRaw<CountRow[]>`
        SELECT COUNT(*)::int AS count FROM "AuditLog"
        WHERE action = 'offstage.quote_failed' AND "createdAt" >= ${since}
      `,
      db.$queryRaw<CountRow[]>`
        SELECT COUNT(*)::int AS count FROM "AuditLog"
        WHERE action = 'offstage.quote_ok' AND "createdAt" >= ${since}
          AND COALESCE(
            (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'degraded',
            'false'
          ) = 'true'
      `,
      db.$queryRaw<CountRow[]>`
        SELECT COUNT(*)::int AS count FROM "AuditLog"
        WHERE action = 'booking.create' AND "createdAt" >= ${since}
          AND jsonb_exists(
            COALESCE(CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END, '{}'::jsonb),
            'offstage'
          )
      `,
      db.$queryRaw<CountRow[]>`
        SELECT COUNT(*)::int AS count FROM "AuditLog"
        WHERE action = 'booking.create' AND "createdAt" >= ${since}
          AND COALESCE(
            (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) #>> '{offstage,degraded}',
            'false'
          ) = 'true'
      `,
      db.$queryRaw<CodeRow[]>`
        SELECT COALESCE(
                 (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'code',
                 'UNKNOWN'
               ) AS code,
               COUNT(*)::int AS count
        FROM "AuditLog"
        WHERE action = 'offstage.quote_failed' AND "createdAt" >= ${since}
        GROUP BY 1
        ORDER BY 2 DESC
      `,
      db.$queryRaw<RecentRow[]>`
        SELECT (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'code' AS code,
               (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'mode' AS mode,
               (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'stageId' AS "stageId",
               (CASE WHEN "metadata" ~ '^\\s*\\{' THEN "metadata"::jsonb END) ->> 'tripId' AS "tripId",
               "createdAt"
        FROM "AuditLog"
        WHERE action = 'offstage.quote_failed' AND "createdAt" >= ${since}
        ORDER BY "createdAt" DESC
        LIMIT ${RECENT_FAILURE_LIMIT}
      `,
    ]);

  const funnel = summarizeOffstageQuotes({
    windowDays: days,
    since,
    ok: okRows[0]?.count ?? 0,
    failed: failedRows[0]?.count ?? 0,
    degraded: degradedRows[0]?.count ?? 0,
    conversions: conversionRows[0]?.count ?? 0,
    degradedConversions: degradedConversionRows[0]?.count ?? 0,
    failuresByCode: codeRows,
  });

  return NextResponse.json({
    ...funnel,
    recentFailures: recentRows.map((row) => ({
      code: row.code || "UNKNOWN",
      mode: row.mode === "pin" ? "pin" : row.mode === "address" ? "address" : null,
      stageId: row.stageId,
      tripId: row.tripId,
      createdAt: row.createdAt,
    })),
  });
}
