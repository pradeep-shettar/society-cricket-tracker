import { istToday, quarterEnd, quarterOf, quarterStart } from "../../shared/domain";
import type { Env } from "../env";
import { all, auditStatement, feeInForce, first, newId, nowIso, runBatch, stmt, SYSTEM_ACTOR, type Actor } from "../lib/db";

export interface RaiseResult {
  quarter: string;
  feePaise: number | null;
  created: number;
  skippedReason?: "no_fee_set";
}

/**
 * The subscription for a quarter: the fee in force on its first day or, if
 * the fee was first set part-way through the quarter, that first fee.
 */
export async function quarterFeeAmount(db: D1Database, quarter: string): Promise<number | null> {
  const atStart = await feeInForce(db, "quarter_fee", quarterStart(quarter));
  if (atStart !== null) return atStart;
  const during = await first<{ amount_paise: number }>(
    db,
    `SELECT amount_paise FROM fee_settings WHERE kind = 'quarter_fee' AND effective_from <= ?
     ORDER BY effective_from ASC, created_at ASC LIMIT 1`,
    quarterEnd(quarter),
  );
  return during?.amount_paise ?? null;
}

export interface RaiseOptions {
  /** Also charge subscribers who joined during the quarter (an admin's explicit choice). */
  includeJoinedDuringQuarter?: boolean;
  /** Accept a fee first set part-way through the quarter (admin actions only, not the nightly job). */
  feeSetDuringQuarter?: boolean;
}

/**
 * Raise one quarter-fee charge for every active subscriber who has never had
 * one for the quarter. By default only those subscribed by the quarter's first
 * day are charged; mid-quarter joiners are an admin's call. A charge that an
 * admin voided or adjusted still counts as handled, so it is never raised again.
 *
 * Everything is one INSERT … SELECT over a JSON list, so a club of any size
 * stays within the Workers free plan's 50 queries per request.
 */
export async function raiseQuarterDues(
  db: D1Database,
  quarter: string,
  actor: Actor,
  ipHash: string | null,
  options: RaiseOptions = {},
): Promise<RaiseResult> {
  const start = quarterStart(quarter);
  const feePaise = options.feeSetDuringQuarter
    ? await quarterFeeAmount(db, quarter)
    : await feeInForce(db, "quarter_fee", start);
  if (feePaise === null) return { quarter, feePaise: null, created: 0, skippedReason: "no_fee_set" };

  // No quarter-fee charge for this subscriber and quarter, live or voided.
  const notYetCharged = (subscriberIdSql: string) =>
    `NOT EXISTS (SELECT 1 FROM charges c
                  WHERE c.payer_type = 'subscriber' AND c.payer_id = ${subscriberIdSql}
                    AND c.kind = 'quarter_fee' AND c.quarter = ?)`;
  const due = await all<{ id: string }>(
    db,
    `SELECT s.id FROM subscribers s
      WHERE s.voided_at IS NULL AND s.status = 'active' AND s.joined_on <= ?
        AND ${notYetCharged("s.id")}`,
    options.includeJoinedDuringQuarter ? quarterEnd(quarter) : start,
    quarter,
  );
  if (due.length === 0) return { quarter, feePaise, created: 0 };

  const rows = due.map((s) => ({ id: newId(), subscriberId: s.id }));
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date,
                            created_at, created_by, updated_at)
       SELECT json_extract(r.value, '$.id'), 'subscriber', json_extract(r.value, '$.subscriberId'),
              'quarter_fee', ?, ?, ?, ?, ?, ?
         FROM json_each(?) r
        WHERE ${notYetCharged("json_extract(r.value, '$.subscriberId')")}`,
      quarter,
      feePaise,
      start,
      now,
      actor.email,
      now,
      JSON.stringify(rows),
      quarter,
    ),
    auditStatement(db, actor, ipHash, {
      action: "dues.raise",
      entity: "quarter",
      entityId: quarter,
      after: { feePaise, subscribers: rows.map((r) => r.subscriberId), includeJoinedDuringQuarter: !!options.includeJoinedDuringQuarter },
    }),
  ]);
  return { quarter, feePaise, created: rows.length };
}

/** Cron entry point: make sure the current quarter's dues exist. */
export async function runDailyJob(env: Env): Promise<RaiseResult> {
  const quarter = quarterOf(istToday());
  return raiseQuarterDues(env.DB, quarter, SYSTEM_ACTOR, null);
}
