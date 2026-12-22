import type { Context } from "hono";
import { istToday, previousQuarter, quarterEnd, quarterLabel, quarterOf, quarterShortLabel, quarterStart, splitByMatch, type ShareMember, type ShareSlot, type SubscriptionMode } from "../../shared/domain";
import type { AppEnv, Env } from "../env";
import { all, auditStatement, feeInForce, first, getQuarterShift, getSubscriptionMode, newId, nowIso, runBatch, stmt, SYSTEM_ACTOR, type Actor } from "../lib/db";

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
export async function fixedQuarterFee(db: D1Database, quarter: string): Promise<number | null> {
  const shift = await getQuarterShift(db);
  const atStart = await feeInForce(db, "quarter_fee", quarterStart(quarter, shift));
  if (atStart !== null) return atStart;
  const during = await first<{ amount_paise: number }>(
    db,
    `SELECT amount_paise FROM fee_settings WHERE kind = 'quarter_fee' AND effective_from <= ?
     ORDER BY effective_from ASC, created_at ASC LIMIT 1`,
    quarterEnd(quarter, shift),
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
  const shift = await getQuarterShift(db);
  const start = quarterStart(quarter, shift);
  const feePaise = options.feeSetDuringQuarter
    ? await fixedQuarterFee(db, quarter)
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
    options.includeJoinedDuringQuarter ? quarterEnd(quarter, shift) : start,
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

// ---------------------------------------------------------------------------
// Shared ground cost: the quarter's booked slots, split equally
// ---------------------------------------------------------------------------

/** Booked and played slots dated in the quarter (cancelled or removed ones don't count). */
async function quarterSlots(db: D1Database, quarter: string, shift: number): Promise<ShareSlot[]> {
  return all<ShareSlot>(
    db,
    `SELECT slot_date AS date, ground_fee_paise AS feePaise FROM slots
      WHERE voided_at IS NULL AND status <> 'cancelled' AND slot_date BETWEEN ? AND ?
      ORDER BY slot_date`,
    quarterStart(quarter, shift),
    quarterEnd(quarter, shift),
  );
}

type Participant = { id: string; charge_id: string | null; amount_paise: number | null; shares_from: string | null };

/** Who shares a quarter, and from when: `from` is null for anyone in from the quarter's start. */
function members(people: Participant[], start: string): ShareMember[] {
  return people.map((p) => ({ id: p.id, from: p.shares_from && p.shares_from > start ? p.shares_from : null }));
}

/**
 * Who shares a quarter's cost: everyone already charged for it, plus every
 * active subscriber subscribed by its last day whose charge wasn't waived
 * (a waived charge is a voided one, and stays waived).
 */
async function quarterParticipants(db: D1Database, quarter: string, shift: number) {
  return all<Participant>(
    db,
    `SELECT s.id, c.id AS charge_id, c.amount_paise, s.shares_from
       FROM subscribers s
       LEFT JOIN charges c ON c.payer_type = 'subscriber' AND c.payer_id = s.id AND c.kind = 'quarter_fee'
                          AND c.quarter = ? AND c.voided_at IS NULL
      WHERE s.voided_at IS NULL
        AND (c.id IS NOT NULL
             OR (s.status = 'active' AND s.joined_on <= ?
                 AND NOT EXISTS (SELECT 1 FROM charges w
                                  WHERE w.payer_type = 'subscriber' AND w.payer_id = s.id
                                    AND w.kind = 'quarter_fee' AND w.quarter = ?)))`,
    quarter,
    quarterEnd(quarter, shift),
    quarter,
  );
}

export interface QuarterSubscription {
  quarter: string;
  /** "Dec 2026–Feb 2027" and "Dec–Feb" */
  label: string;
  shortLabel: string;
  start: string;
  end: string;
  mode: SubscriptionMode;
  /** What each subscriber owes for the quarter (null: fixed mode with no fee set). */
  feePaise: number | null;
  /** Shared mode: the slots counted, their total cost and how many share it. */
  slotCount: number;
  totalPaise: number;
  subscriberCount: number;
  /** Shared mode: how many of them share only the slots from a later date. */
  partCount: number;
  /**
   * Shared mode: shares are rounded up to whole rupees, so together they come
   * to a little more than the ground cost. The extra goes into the club fund.
   */
  roundingExtraPaise: number;
}

/** How this quarter's subscription is worked out, for showing on screen. */
export async function quarterSubscription(db: D1Database, quarter: string): Promise<QuarterSubscription> {
  const mode = await getSubscriptionMode(db);
  const shift = await getQuarterShift(db);
  const dates = {
    quarter,
    label: quarterLabel(quarter, shift),
    shortLabel: quarterShortLabel(quarter, shift),
    start: quarterStart(quarter, shift),
    end: quarterEnd(quarter, shift),
  };
  if (mode === "fixed") {
    return {
      ...dates,
      mode,
      feePaise: await fixedQuarterFee(db, quarter),
      slotCount: 0,
      totalPaise: 0,
      subscriberCount: 0,
      partCount: 0,
      roundingExtraPaise: 0,
    };
  }
  const [slots, people] = await Promise.all([quarterSlots(db, quarter, shift), quarterParticipants(db, quarter, shift)]);
  const sharing = members(people, dates.start);
  const split = splitByMatch(slots, sharing);
  const collected = [...split.amounts.values()].reduce((a, b) => a + b, 0);
  return {
    ...dates,
    mode,
    // What someone in for the whole quarter pays.
    feePaise: split.fullSharePaise,
    slotCount: slots.length,
    totalPaise: slots.reduce((sum, s) => sum + s.feePaise, 0),
    subscriberCount: people.length,
    partCount: sharing.filter((m) => m.from !== null).length,
    roundingExtraPaise: Math.max(collected - split.coveredPaise, 0),
  };
}

export interface SharePreview {
  quarter: string;
  label: string;
  /** Slots this quarter, and how many of them the new subscriber would share. */
  totalMatches: number;
  matches: number;
  /** What the new subscriber would owe. */
  sharePaise: number;
  /** A whole-quarter subscriber's share now, and once the new subscriber joins. */
  fullShareNowPaise: number;
  fullShareAfterPaise: number;
}

/**
 * What adding a subscriber to this quarter's split would do: their share
 * (whole quarter when `from` is null, else only the slots from that date)
 * and everyone else's share before and after.
 */
export async function previewShare(db: D1Database, from: string | null): Promise<SharePreview> {
  const shift = await getQuarterShift(db);
  const quarter = quarterOf(istToday(), shift);
  const start = quarterStart(quarter, shift);
  const [slots, people] = await Promise.all([quarterSlots(db, quarter, shift), quarterParticipants(db, quarter, shift)]);
  const sharing = members(people, start);
  const joiner = { id: "new-subscriber", from: from && from > start ? from : null };
  const after = splitByMatch(slots, [...sharing, joiner]);
  return {
    quarter,
    label: quarterLabel(quarter, shift),
    totalMatches: slots.length,
    matches: slots.filter((s) => joiner.from === null || s.date >= joiner.from).length,
    sharePaise: after.amounts.get(joiner.id) ?? 0,
    fullShareNowPaise: splitByMatch(slots, sharing).fullSharePaise,
    fullShareAfterPaise: after.fullSharePaise,
  };
}

/** This quarter, by the club's quarter dates. */
export async function currentQuarter(db: D1Database): Promise<string> {
  return quarterOf(istToday(), await getQuarterShift(db));
}

/**
 * Bring every share of a quarter up to date: new subscribers get a charge,
 * existing charges move to the new equal share. One UPDATE and one INSERT,
 * however many subscribers, to stay within the free plan's query limits.
 */
export async function syncQuarterShares(db: D1Database, quarter: string, actor: Actor, ipHash: string | null) {
  const shift = await getQuarterShift(db);
  const [slots, people] = await Promise.all([quarterSlots(db, quarter, shift), quarterParticipants(db, quarter, shift)]);
  const split = splitByMatch(slots, members(people, quarterStart(quarter, shift)));
  const sharePaise = split.fullSharePaise;
  const owed = (id: string) => split.amounts.get(id) ?? 0;
  // Each person's own share: equal for the whole quarter, less for anyone in only from a later date.
  const toUpdate = people
    .filter((p) => p.charge_id && p.amount_paise !== owed(p.id))
    .map((p) => ({ id: p.charge_id as string, a: owed(p.id) }));
  const toAdd = people.filter((p) => !p.charge_id && owed(p.id) > 0).map((p) => ({ id: newId(), subscriberId: p.id, a: owed(p.id) }));
  if (toUpdate.length === 0 && toAdd.length === 0) return { quarter, sharePaise, updated: 0, created: 0 };

  const now = nowIso();
  const statements: D1PreparedStatement[] = [];
  if (toUpdate.length > 0) {
    const rows = JSON.stringify(toUpdate);
    statements.push(
      stmt(
        db,
        `UPDATE charges
            SET amount_paise = (SELECT json_extract(r.value, '$.a') FROM json_each(?) r WHERE json_extract(r.value, '$.id') = charges.id),
                updated_at = ?, version = version + 1
          WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?)) AND voided_at IS NULL`,
        rows,
        now,
        rows,
      ),
    );
  }
  if (toAdd.length > 0) {
    statements.push(
      stmt(
        db,
        `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date, created_at, created_by, updated_at)
         SELECT json_extract(r.value, '$.id'), 'subscriber', json_extract(r.value, '$.subscriberId'), 'quarter_fee', ?,
                json_extract(r.value, '$.a'), ?, ?, ?, ?
           FROM json_each(?) r
          WHERE NOT EXISTS (SELECT 1 FROM charges c
                             WHERE c.payer_type = 'subscriber' AND c.payer_id = json_extract(r.value, '$.subscriberId')
                               AND c.kind = 'quarter_fee' AND c.quarter = ?)`,
        quarter,
        quarterStart(quarter, shift),
        now,
        actor.email,
        now,
        JSON.stringify(toAdd),
        quarter,
      ),
    );
  }
  statements.push(
    auditStatement(db, actor, ipHash, {
      action: "dues.share",
      entity: "quarter",
      entityId: quarter,
      after: {
        slotCount: slots.length,
        totalPaise: slots.reduce((sum, s) => sum + s.feePaise, 0),
        subscribers: people.length,
        partQuarter: people.filter((p) => p.shares_from && p.shares_from > quarterStart(quarter, shift)).length,
        sharePaise,
        updated: toUpdate.length,
        added: toAdd.length,
      },
    }),
  );
  await runBatch(db, statements);
  return { quarter, sharePaise, updated: toUpdate.length, created: toAdd.length };
}

/**
 * After anything that changes a quarter's cost or who shares it: re-split the
 * affected quarters (in shared mode only, and never quarters that haven't
 * started; those are charged on their first day).
 */
export async function refreshShares(db: D1Database, dates: (string | null | undefined)[], actor: Actor, ipHash: string | null) {
  if ((await getSubscriptionMode(db)) !== "ground_share") return;
  const shift = await getQuarterShift(db);
  const current = quarterOf(istToday(), shift);
  const quarters = new Set(dates.filter((d): d is string => !!d).map((d) => quarterOf(d, shift)));
  for (const q of [...quarters].sort()) if (q <= current) await syncQuarterShares(db, q, actor, ipHash);
}

/** refreshShares for a request, acting as the signed-in admin. */
export function refreshSharesAfter(c: Context<AppEnv>, dates: (string | null | undefined)[]) {
  const user = c.get("user");
  return refreshShares(c.env.DB, dates, { id: user?.id ?? null, email: user?.email ?? null }, c.get("ipHash") ?? null);
}

/**
 * Cron entry point: make sure the current quarter's dues exist. When shared,
 * also re-check the previous quarter, so a late correction to it (or a request
 * served by an older version during a deploy) can't leave stale shares behind.
 */
export async function runDailyJob(env: Env) {
  const quarter = await currentQuarter(env.DB);
  if ((await getSubscriptionMode(env.DB)) === "ground_share") {
    const previous = await syncQuarterShares(env.DB, previousQuarter(quarter), SYSTEM_ACTOR, null);
    const current = await syncQuarterShares(env.DB, quarter, SYSTEM_ACTOR, null);
    return { ...current, updated: current.updated + previous.updated, created: current.created + previous.created };
  }
  return raiseQuarterDues(env.DB, quarter, SYSTEM_ACTOR, null);
}
