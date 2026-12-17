import { istToday, quarterOf, quarterStart } from "../../shared/domain";
import type { Env } from "../env";
import { all, auditStatement, feeInForce, newId, nowIso, runBatch, stmt, SYSTEM_ACTOR, type Actor } from "../lib/db";

export interface RaiseResult {
  quarter: string;
  feePaise: number | null;
  created: number;
  skippedReason?: "no_fee_set";
}

/**
 * Raise one quarter-fee charge for every subscriber who was active at the
 * start of the quarter and has never had one for it. A charge that an admin
 * voided or adjusted still counts as handled, so it is never raised again.
 * Mid-quarter joiners are left for an admin to set.
 */
export async function raiseQuarterDues(
  db: D1Database,
  quarter: string,
  actor: Actor,
  ipHash: string | null,
): Promise<RaiseResult> {
  const start = quarterStart(quarter);
  const feePaise = await feeInForce(db, "quarter_fee", start);
  if (feePaise === null) return { quarter, feePaise: null, created: 0, skippedReason: "no_fee_set" };

  const due = await all<{ id: string }>(
    db,
    `SELECT s.id FROM subscribers s
      WHERE s.voided_at IS NULL AND s.status = 'active' AND s.joined_on <= ?
        AND NOT EXISTS (
          SELECT 1 FROM charges c
           WHERE c.payer_type = 'subscriber' AND c.payer_id = s.id
             AND c.kind = 'quarter_fee' AND c.quarter = ?)`,
    start,
    quarter,
  );
  if (due.length === 0) return { quarter, feePaise, created: 0 };

  const now = nowIso();
  const inserts = due.map((s) =>
    stmt(
      db,
      `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date,
                            created_at, created_by, updated_at)
       VALUES (?, 'subscriber', ?, 'quarter_fee', ?, ?, ?, ?, ?, ?)`,
      newId(),
      s.id,
      quarter,
      feePaise,
      start,
      now,
      actor.email,
      now,
    ),
  );
  // D1 batches are transactions; keep each one a sensible size.
  for (let i = 0; i < inserts.length; i += 50) {
    const chunk = inserts.slice(i, i + 50);
    const auditRow = auditStatement(db, actor, ipHash, {
      action: "dues.raise",
      entity: "quarter",
      entityId: quarter,
      after: { feePaise, subscribers: due.slice(i, i + 50).map((s) => s.id) },
    });
    await runBatch(db, [...chunk, auditRow]);
  }
  return { quarter, feePaise, created: due.length };
}

/** Cron entry point: make sure the current quarter's dues exist. */
export async function runDailyJob(env: Env): Promise<RaiseResult> {
  const quarter = quarterOf(istToday());
  return raiseQuarterDues(env.DB, quarter, SYSTEM_ACTOR, null);
}
