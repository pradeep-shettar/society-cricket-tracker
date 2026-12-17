import type { Context } from "hono";
import { quarterShift, type GroundFees, type SubscriptionMode } from "../../shared/domain";
import type { AppEnv } from "../env";

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

type Param = string | number | null | undefined | boolean;

const clean = (params: Param[]) =>
  params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p));

export function stmt(db: D1Database, sql: string, ...params: Param[]): D1PreparedStatement {
  return db.prepare(sql).bind(...clean(params));
}

export async function first<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T | null> {
  return (await stmt(db, sql, ...params).first<T>()) ?? null;
}

export async function all<T>(db: D1Database, sql: string, ...params: Param[]): Promise<T[]> {
  const result = await stmt(db, sql, ...params).all<T>();
  return result.results ?? [];
}

/** Run statements as one transaction: all succeed or none do. */
export async function runBatch(db: D1Database, statements: D1PreparedStatement[]) {
  if (statements.length === 0) return [];
  return db.batch(statements);
}

const VERSIONED_TABLES = new Set([
  "subscribers",
  "outside_teams",
  "unsubscribed_players",
  "slots",
  "match_days",
  "payments",
  "expenses",
  "charges",
  "app_users",
]);

/**
 * Optimistic locking. Put this first in a batch: if the record's version is
 * not the one the admin loaded, it inserts NULL into a NOT NULL column and
 * the whole batch rolls back (reported as 409 "stale").
 */
export function guardVersion(db: D1Database, table: string, id: string, version: number) {
  if (!VERSIONED_TABLES.has(table)) throw new Error(`no version guard for ${table}`);
  return stmt(
    db,
    `INSERT INTO concurrency_guard (must_match)
     SELECT NULL WHERE COALESCE((SELECT version FROM ${table} WHERE id = ?), -1) <> ?`,
    id,
    version,
  );
}

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

export interface Actor {
  id: string | null;
  email: string | null;
}

export function auditStatement(db: D1Database, actor: Actor, ipHash: string | null, entry: AuditEntry) {
  return stmt(
    db,
    `INSERT INTO audit_log (at, actor_user_id, actor_email, action, entity, entity_id, before_json, after_json, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nowIso(),
    actor.id,
    actor.email,
    entry.action,
    entry.entity,
    entry.entityId ?? null,
    entry.before === undefined ? null : JSON.stringify(entry.before),
    entry.after === undefined ? null : JSON.stringify(entry.after),
    ipHash,
  );
}

/** Audit row for the signed-in user making this request. */
export function audit(c: Context<AppEnv>, entry: AuditEntry) {
  const user = c.get("user");
  return auditStatement(
    c.env.DB,
    { id: user?.id ?? null, email: user?.email ?? null },
    c.get("ipHash") ?? null,
    entry,
  );
}

export const SYSTEM_ACTOR: Actor = { id: null, email: "system" };

/** The two ground fees from Settings (either may be unset). */
export async function getGroundFees(db: D1Database): Promise<GroundFees> {
  const rows = await all<{ key: string; value: string }>(
    db,
    "SELECT key, value FROM app_settings WHERE key IN ('ground_fee_paise', 'outside_ground_fee_paise')",
  );
  const get = (key: string) => {
    const v = rows.find((r) => r.key === key)?.value;
    return v === undefined || v === "" ? null : Number(v);
  };
  return { perSlotPaise: get("ground_fee_paise"), outsideQuotePaise: get("outside_ground_fee_paise") };
}

/** How subscriptions are worked out: a fixed fee per quarter, or the quarter's ground cost shared equally. */
export async function getSubscriptionMode(db: D1Database): Promise<SubscriptionMode> {
  const row = await first<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'subscription_mode'");
  return row?.value === "ground_share" ? "ground_share" : "fixed";
}

/** The month the club's quarters start in (1 = Jan/Apr/Jul/Oct, the default). */
export async function getQuarterStartMonth(db: D1Database): Promise<number> {
  const row = await first<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'quarter_start_month'");
  const month = row ? Number(row.value) : 1;
  return month >= 1 && month <= 3 ? month : 1;
}

/** Months to shift dates so the club's quarters line up with calendar quarters. */
export async function getQuarterShift(db: D1Database): Promise<number> {
  return quarterShift(await getQuarterStartMonth(db));
}

/** Read a key from app_settings. */
export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await first<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", key);
  return row?.value ?? null;
}

export function setSettingStatement(db: D1Database, key: string, value: string, by: string | null) {
  return stmt(
    db,
    `INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    key,
    value,
    nowIso(),
    by,
  );
}

/** Fee in force on a date (the latest entry effective on or before it). */
export async function feeInForce(
  db: D1Database,
  kind: "quarter_fee" | "match_fee",
  onDate: string,
): Promise<number | null> {
  const row = await first<{ amount_paise: number }>(
    db,
    `SELECT amount_paise FROM fee_settings WHERE kind = ? AND effective_from <= ?
     ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
    kind,
    onDate,
  );
  return row?.amount_paise ?? null;
}
