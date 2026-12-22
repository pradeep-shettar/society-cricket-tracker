import { Hono } from "hono";
import { z } from "zod";
import { cleanName, istToday, nameKey, normalizeIndianPhone, phoneLast4, quarterLabel } from "../../shared/domain";
import type { AppEnv } from "../env";
import { isAdmin, requireActive, requireAdmin } from "../lib/auth";
import { all, audit, first, getQuarterShift, guardVersion, newId, nowIso, runBatch, stmt } from "../lib/db";
import { badRequest, conflict, notFound } from "../lib/errors";
import { body, query, zDate, zName, zOptionalText, zPaise, zPayerType, zReason, zVersion } from "../lib/validate";
import { currentQuarter, previewShare, quarterSubscription, refreshSharesAfter } from "../services/dues";
import { balanceOf, balancesFor, payerName } from "../services/ledger";

const r = new Hono<AppEnv>();

function phoneOrNull(raw: string | null | undefined, field = "phone"): string | null {
  if (!raw || !raw.trim()) return null;
  const phone = normalizeIndianPhone(raw);
  if (!phone) throw badRequest(`${field}: enter a 10-digit Indian mobile number`);
  return phone;
}

async function inLedger(db: D1Database, payerType: string, payerId: string) {
  const row = await first<{ n: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM charges WHERE payer_type = ? AND payer_id = ? AND voided_at IS NULL)
          + (SELECT COUNT(*) FROM payments WHERE payer_type = ? AND payer_id = ? AND voided_at IS NULL) AS n`,
    payerType,
    payerId,
    payerType,
    payerId,
  );
  return (row?.n ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Subscribed players
// ---------------------------------------------------------------------------

interface SubscriberRow {
  id: string;
  name: string;
  status: "active" | "left";
  joined_on: string;
  shares_from: string | null;
  version: number;
  login_email: string | null;
  login_pending: number;
}

r.get("/subscribers", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const quarter = await currentQuarter(db);
  // Independent reads, waited for together.
  const [rows, balances, subscription] = await Promise.all([
    all<SubscriberRow>(
      db,
      `SELECT s.id, s.name, s.status, s.joined_on, s.shares_from, s.version,
              (SELECT email FROM app_users u WHERE u.subscriber_id = s.id AND u.status = 'active' LIMIT 1) AS login_email,
              (SELECT COUNT(*) FROM app_users u WHERE u.subscriber_id = s.id AND u.status = 'pending') AS login_pending
         FROM subscribers s WHERE s.voided_at IS NULL ORDER BY s.name`,
    ),
    balancesFor(db, "subscriber", undefined, quarter),
    quarterSubscription(db, quarter),
  ]);
  const admin = isAdmin(user);
  return c.json({
    quarter: subscription,
    subscribers: rows.map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status,
      joinedOn: s.joined_on,
      // Shares only the slots from this date on in the quarter it falls in (null: every slot).
      sharesFrom: s.shares_from,
      version: s.version,
      hasLogin: !!s.login_email,
      loginPending: s.login_pending > 0,
      loginEmail: admin ? s.login_email : null,
      isMe: s.id === user.subscriberId,
      ...balanceOf(balances, s.id),
      quarterFee: balanceOf(balances, s.id).quarterFee ?? { status: "not_charged", feePaise: 0, paidPaise: 0 },
    })),
  });
});

const subscriberInput = z.object({
  name: zName,
  joinedOn: zDate,
  status: z.enum(["active", "left"]).default("active"),
});

async function assertUniqueSubscriberName(db: D1Database, name: string, exceptId?: string) {
  const others = await all<{ id: string; name: string }>(
    db,
    "SELECT id, name FROM subscribers WHERE voided_at IS NULL",
  );
  const key = nameKey(name);
  if (others.some((o) => o.id !== exceptId && nameKey(o.name) === key)) {
    throw conflict("duplicate_name", "Another subscriber has this name. Add an initial or surname to tell them apart.");
  }
}

const newSubscriberInput = subscriberInput.extend({
  /**
   * This quarter's subscription, decided while adding them: "owes" charges it
   * (in shared mode they simply join the split), "paid" also records a payment
   * of paidPaise (the fixed fee if left out), "skip" waives this quarter.
   * Left out, the usual rule applies.
   */
  thisQuarter: z.enum(["owes", "paid", "skip"]).optional(),
  /**
   * Shared mode only, for someone joining part-way through this quarter: they
   * share only the slots from this date on, and those slots are split among
   * one more person. Left out, they share the whole quarter. Set only when adding.
   */
  sharesFrom: zDate.optional(),
  paidPaise: zPaise.optional(),
  paidMode: z.enum(["cash", "upi", "bank"]).default("cash"),
});

/** What adding someone would do to this quarter's shares, shown to the admin before they add them. */
r.get("/subscribers/share-preview", async (c) => {
  requireAdmin(c);
  const { from } = query(c, z.object({ from: zDate.optional() }));
  return c.json(await previewShare(c.env.DB, from ?? null));
});

r.post("/subscribers", async (c) => {
  const user = requireAdmin(c);
  const input = await body(c, newSubscriberInput);
  const db = c.env.DB;
  const name = cleanName(input.name);
  await assertUniqueSubscriberName(db, name);
  const id = newId();
  const now = nowIso();
  const today = istToday();
  const quarter = await currentQuarter(db);
  const statements: D1PreparedStatement[] = [];
  const sub = await quarterSubscription(db, quarter);
  let sharesFrom: string | null = null;
  if (input.sharesFrom) {
    if (sub.mode !== "ground_share") throw badRequest("sharesFrom: only when subscribers share the ground cost");
    if (input.status !== "active" || input.thisQuarter === "skip") throw badRequest("sharesFrom: only for someone sharing this quarter");
    if (input.sharesFrom > sub.end) throw badRequest(`sharesFrom: pick a date in ${sub.label}`);
    // From the quarter's first day is simply the whole quarter.
    sharesFrom = input.sharesFrom > sub.start ? input.sharesFrom : null;
  }
  statements.push(
    stmt(
      db,
      `INSERT INTO subscribers (id, name, status, joined_on, shares_from, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      input.status,
      input.joinedOn,
      sharesFrom,
      now,
      now,
    ),
  );
  const chargeStatement = (amountPaise: number, voided: boolean) =>
    stmt(
      db,
      `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date, created_at, created_by, updated_at,
                            voided_at, voided_by, void_reason)
       VALUES (?, 'subscriber', ?, 'quarter_fee', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      id,
      quarter,
      amountPaise,
      sub.start,
      now,
      user.email,
      now,
      voided ? now : null,
      voided ? user.email : null,
      voided ? "Not charged this quarter (joined part-way through)" : null,
    );
  let paidPaise: number | null = null;
  if (input.thisQuarter) {
    if (input.status !== "active") throw badRequest("thisQuarter: only active subscribers pay a subscription");
    if (input.thisQuarter === "skip") {
      statements.push(chargeStatement(0, true));
    } else if (sub.mode === "fixed") {
      if (sub.feePaise === null) throw conflict("no_fee_set", "Set the quarterly fee in Settings first.");
      statements.push(chargeStatement(sub.feePaise, false));
      if (input.thisQuarter === "paid") paidPaise = input.paidPaise ?? sub.feePaise;
    } else if (input.thisQuarter === "paid") {
      // Shared mode: the charge is created by the re-split below; just record what they paid.
      if (!input.paidPaise) throw badRequest("paidPaise: enter how much they paid");
      paidPaise = input.paidPaise;
    }
  }
  if (paidPaise) {
    statements.push(
      stmt(
        db,
        `INSERT INTO payments (id, payer_type, payer_id, amount_paise, paid_on, mode, note, status, recorded_by,
                               decided_by, decided_at, created_at, updated_at)
         VALUES (?, 'subscriber', ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?)`,
        newId(),
        id,
        paidPaise,
        today,
        input.paidMode,
        `${sub.label} subscription, paid before being added to the app`,
        user.email,
        user.email,
        now,
        now,
        now,
      ),
    );
  }
  statements.push(
    audit(c, {
      action: "subscriber.create",
      entity: "subscriber",
      entityId: id,
      after: { ...input, name, sharesFrom, ...(input.thisQuarter ? { quarter, mode: sub.mode } : {}) },
    }),
  );
  await runBatch(db, statements);
  await refreshSharesAfter(c, [today, input.joinedOn]);
  return c.json({ id }, 201);
});

r.put("/subscribers/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, subscriberInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const before = await first<SubscriberRow>(db, "SELECT * FROM subscribers WHERE id = ? AND voided_at IS NULL", id);
  if (!before) throw notFound("Subscriber");
  const name = cleanName(input.name);
  await assertUniqueSubscriberName(db, name, id);
  await runBatch(db, [
    guardVersion(db, "subscribers", id, input.version),
    stmt(
      db,
      `UPDATE subscribers SET name = ?, joined_on = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
      name,
      input.joinedOn,
      input.status,
      nowIso(),
      id,
    ),
    audit(c, {
      action: "subscriber.update",
      entity: "subscriber",
      entityId: id,
      before: { name: before.name, joinedOn: before.joined_on, status: before.status },
      after: { name, joinedOn: input.joinedOn, status: input.status },
    }),
  ]);
  await refreshSharesAfter(c, [istToday(), before.joined_on, input.joinedOn]);
  return c.json({ ok: true });
});

r.delete("/subscribers/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await first<SubscriberRow>(db, "SELECT * FROM subscribers WHERE id = ? AND voided_at IS NULL", id);
  if (!before) throw notFound("Subscriber");
  const login = await first(db, "SELECT id FROM app_users WHERE subscriber_id = ? AND status IN ('active', 'pending')", id);
  // An unpaid subscription charge alone doesn't stop the removal of someone added by mistake: it goes too.
  const other = await first<{ n: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM charges WHERE payer_type = 'subscriber' AND payer_id = ? AND voided_at IS NULL AND kind <> 'quarter_fee')
          + (SELECT COUNT(*) FROM payments WHERE payer_type = 'subscriber' AND payer_id = ? AND voided_at IS NULL) AS n`,
    id,
    id,
  );
  if (login || (other?.n ?? 0) > 0) {
    throw conflict("in_use", "This subscriber has money records or a login. Mark them as Left instead.");
  }
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE charges SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE payer_type = 'subscriber' AND payer_id = ? AND voided_at IS NULL`,
      now,
      user.email,
      "Subscriber removed",
      now,
      id,
    ),
    stmt(
      db,
      `UPDATE subscribers SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "subscriber.void", entity: "subscriber", entityId: id, before: { name: before.name }, after: { reason } }),
  ]);
  await refreshSharesAfter(c, [istToday(), before.joined_on]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Outside (opponent) teams
// ---------------------------------------------------------------------------

interface TeamViewRow {
  team_id: string;
  name: string;
  total_they_owe_paise: number;
  balance_to_pay_paise: number;
  played_on_dates: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  version: number;
}

r.get("/outside-teams", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const [rows, balances] = await Promise.all([
    all<TeamViewRow>(
      db,
      `SELECT v.*, t.contact_name, t.contact_phone, t.version
         FROM v_outside_team_balances v JOIN outside_teams t ON t.id = v.team_id ORDER BY v.name`,
    ),
    balancesFor(db, "outside_team"),
  ]);
  const admin = isAdmin(user);
  return c.json({
    teams: rows.map((t) => ({
      id: t.team_id,
      name: t.name,
      contactName: admin ? t.contact_name : null,
      contactPhone: admin ? t.contact_phone : null,
      totalTheyOwePaise: t.total_they_owe_paise,
      playedOnDates: t.played_on_dates ? t.played_on_dates.split(",") : [],
      version: t.version,
      ...balanceOf(balances, t.team_id),
    })),
  });
});

const teamInput = z.object({
  name: zName,
  contactName: zOptionalText(60),
  contactPhone: zOptionalText(20),
});

r.post("/outside-teams", async (c) => {
  requireAdmin(c);
  const input = await body(c, teamInput);
  const db = c.env.DB;
  const name = cleanName(input.name);
  const phone = phoneOrNull(input.contactPhone, "contactPhone");
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO outside_teams (id, name, name_key, contact_name, contact_phone, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      nameKey(name),
      input.contactName,
      phone,
      now,
      now,
    ),
    audit(c, { action: "outside_team.create", entity: "outside_team", entityId: id, after: { name, contactName: input.contactName, contactPhone: phone } }),
  ]);
  return c.json({ id }, 201);
});

r.put("/outside-teams/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, teamInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const before = await first<{ name: string; contact_name: string | null; contact_phone: string | null }>(
    db,
    "SELECT name, contact_name, contact_phone FROM outside_teams WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Outside team");
  const name = cleanName(input.name);
  const phone = phoneOrNull(input.contactPhone, "contactPhone");
  await runBatch(db, [
    guardVersion(db, "outside_teams", id, input.version),
    stmt(
      db,
      `UPDATE outside_teams SET name = ?, name_key = ?, contact_name = ?, contact_phone = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      name,
      nameKey(name),
      input.contactName,
      phone,
      nowIso(),
      id,
    ),
    audit(c, {
      action: "outside_team.update",
      entity: "outside_team",
      entityId: id,
      before,
      after: { name, contact_name: input.contactName, contact_phone: phone },
    }),
  ]);
  return c.json({ ok: true });
});

r.delete("/outside-teams/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await first<{ name: string }>(db, "SELECT name FROM outside_teams WHERE id = ? AND voided_at IS NULL", id);
  if (!before) throw notFound("Outside team");
  const played = await first(
    db,
    `SELECT 1 FROM match_day_teams mt JOIN match_days m ON m.id = mt.match_day_id
      WHERE mt.outside_team_id = ? AND m.voided_at IS NULL LIMIT 1`,
    id,
  );
  if (played || (await inLedger(db, "outside_team", id))) {
    throw conflict("in_use", "This team is on a match day or has money records, so it can't be removed.");
  }
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE outside_teams SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "outside_team.void", entity: "outside_team", entityId: id, before, after: { reason } }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Unsubscribed players (guests)
// ---------------------------------------------------------------------------

interface PlayerViewRow {
  player_id: string;
  name: string;
  played_on_dates: string | null;
  total_they_owe_paise: number;
  balance_to_pay_paise: number;
  phone: string | null;
  name_key: string;
  version: number;
}

r.get("/unsubscribed-players", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const [rows, balances] = await Promise.all([
    all<PlayerViewRow>(
      db,
      `SELECT v.*, p.phone, p.name_key, p.version
         FROM v_unsubscribed_player_balances v JOIN unsubscribed_players p ON p.id = v.player_id
        ORDER BY v.name`,
    ),
    balancesFor(db, "unsubscribed_player"),
  ]);
  const admin = isAdmin(user);
  const nameCounts = new Map<string, number>();
  for (const p of rows) nameCounts.set(p.name_key, (nameCounts.get(p.name_key) ?? 0) + 1);
  return c.json({
    players: rows.map((p) => ({
      id: p.player_id,
      name: p.name,
      phone: admin ? p.phone : null,
      sharesName: (nameCounts.get(p.name_key) ?? 0) > 1,
      phoneLast4: admin && p.phone ? phoneLast4(p.phone) : null,
      totalTheyOwePaise: p.total_they_owe_paise,
      playedOnDates: p.played_on_dates ? p.played_on_dates.split(",") : [],
      version: p.version,
      ...balanceOf(balances, p.player_id),
    })),
  });
});

const playerInput = z.object({ name: zName, phone: zOptionalText(20) });

/**
 * Phone is optional until two players share a name. Then every player with
 * that name must have a phone, so the admin either picks the existing person
 * or adds phones to tell them apart.
 */
async function assertNameRule(db: D1Database, name: string, phone: string | null, exceptId?: string) {
  const clashes = await all<{ id: string; name: string; phone: string | null }>(
    db,
    "SELECT id, name, phone FROM unsubscribed_players WHERE name_key = ? AND voided_at IS NULL AND id <> ?",
    nameKey(name),
    exceptId ?? "",
  );
  if (clashes.length === 0) return;
  if (!phone || clashes.some((p) => !p.phone)) {
    throw conflict(
      "name_clash",
      `A player named ${clashes[0]?.name ?? name} already exists. Pick that player, or give both a phone number.`,
      {
        existing: clashes.map((p) => ({
          id: p.id,
          name: p.name,
          hasPhone: !!p.phone,
          phoneLast4: p.phone ? phoneLast4(p.phone) : null,
        })),
      },
    );
  }
}

r.post("/unsubscribed-players", async (c) => {
  requireAdmin(c);
  const input = await body(c, playerInput);
  const db = c.env.DB;
  const name = cleanName(input.name);
  const phone = phoneOrNull(input.phone);
  await assertNameRule(db, name, phone);
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO unsubscribed_players (id, name, name_key, phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      name,
      nameKey(name),
      phone,
      now,
      now,
    ),
    audit(c, { action: "player.create", entity: "unsubscribed_player", entityId: id, after: { name, phone } }),
  ]);
  return c.json({ id }, 201);
});

r.put("/unsubscribed-players/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, playerInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const before = await first<{ name: string; phone: string | null }>(
    db,
    "SELECT name, phone FROM unsubscribed_players WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Player");
  const name = cleanName(input.name);
  const phone = phoneOrNull(input.phone);
  await assertNameRule(db, name, phone, id);
  await runBatch(db, [
    guardVersion(db, "unsubscribed_players", id, input.version),
    stmt(
      db,
      `UPDATE unsubscribed_players SET name = ?, name_key = ?, phone = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      name,
      nameKey(name),
      phone,
      nowIso(),
      id,
    ),
    audit(c, { action: "player.update", entity: "unsubscribed_player", entityId: id, before, after: { name, phone } }),
  ]);
  return c.json({ ok: true });
});

r.delete("/unsubscribed-players/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await first<{ name: string }>(
    db,
    "SELECT name FROM unsubscribed_players WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Player");
  const played = await first(
    db,
    `SELECT 1 FROM match_day_guests g JOIN match_days m ON m.id = g.match_day_id
      WHERE g.player_id = ? AND m.voided_at IS NULL LIMIT 1`,
    id,
  );
  if (played || (await inLedger(db, "unsubscribed_player", id))) {
    throw conflict("in_use", "This player is on a match day or has money records, so they can't be removed.");
  }
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE unsubscribed_players SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "player.void", entity: "unsubscribed_player", entityId: id, before, after: { reason } }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// One payer's history: what they owe and what they paid
// ---------------------------------------------------------------------------

r.get("/ledger/:payerType/:payerId", async (c) => {
  const user = requireActive(c);
  const payerType = zPayerType.parse(c.req.param("payerType"));
  const payerId = c.req.param("payerId");
  const db = c.env.DB;
  const name = await payerName(db, payerType, payerId);
  if (!name) throw notFound("Payer");
  const admin = isAdmin(user);
  const charges = await all(
    db,
    `SELECT c.id, c.kind, c.quarter, c.match_day_id AS matchDayId, c.amount_paise AS amountPaise,
            c.charge_date AS chargeDate, c.note, c.version, c.voided_at AS voidedAt, c.void_reason AS voidReason
       FROM charges c
      WHERE c.payer_type = ? AND c.payer_id = ? ${admin ? "" : "AND c.voided_at IS NULL"}
      ORDER BY c.charge_date DESC, c.created_at DESC`,
    payerType,
    payerId,
  );
  const payments = await all(
    db,
    `SELECT id, amount_paise AS amountPaise, paid_on AS paidOn, mode, upi_ref AS upiRef, note, status, version,
            voided_at AS voidedAt, void_reason AS voidReason
       FROM payments
      WHERE payer_type = ? AND payer_id = ? ${admin ? "" : "AND voided_at IS NULL"}
      ORDER BY paid_on DESC, created_at DESC`,
    payerType,
    payerId,
  );
  const balance = balanceOf(await balancesFor(db, payerType, payerId), payerId);
  const shift = await getQuarterShift(db);
  return c.json({
    payerType,
    payerId,
    name,
    balance,
    charges: charges.map((ch) => {
      const q = (ch as { quarter: string | null }).quarter;
      return { ...(ch as object), quarterLabel: q ? quarterLabel(q, shift) : null };
    }),
    payments,
  });
});

export default r;
