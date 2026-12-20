import { Hono } from "hono";
import { z } from "zod";
import { cleanName, istToday, quarterStart } from "../../shared/domain";
import type { AppEnv } from "../env";
import { isAdmin, requireActive, requireAdmin, requireOwner } from "../lib/auth";
import { all, audit, feeInForce, first, forgetSettings, getGroundFees, getQuarterShift, getQuarterStartMonth, getSetting, getSubscriptionMode, newId, nowIso, readMany, runBatch, setSettingStatement, stmt } from "../lib/db";
import { conflict, notFound } from "../lib/errors";
import { randomJoinCode } from "../lib/security";
import { body, query, zDate, zName, zPaise, zUpiId } from "../lib/validate";
import { currentQuarter, quarterSubscription, refreshShares, refreshSharesAfter } from "../services/dues";
import { balanceOf, balancesFor, fundSummary } from "../services/ledger";
import { slotFeeMismatches, slotFeeMove } from "../services/slotfees";
import { listSlots } from "./matches";

const r = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// Home page: everything in one request
// ---------------------------------------------------------------------------

r.get("/dashboard", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const admin = isAdmin(user);
  type ExpenseRow = {
    id: string;
    category: "ground" | "balls";
    amountPaise: number;
    spentOn: string;
    ballCount: number | null;
    note: string | null;
    slotDate: string | null;
    movedToDate: string | null;
  };
  // Everything on the home page is independent: one batch of plain reads, run
  // side by side with balances, the fund and the slots, so the page waits
  // for the database about once rather than a dozen times.
  const [[subscribers, expenses, pendingRows], balances, fund, slots, subscription] = await Promise.all([
    readMany(db, [
      stmt(db, "SELECT id, name, status FROM subscribers WHERE voided_at IS NULL ORDER BY name"),
      stmt(
        db,
        `SELECT e.id, e.category, e.amount_paise AS amountPaise, e.spent_on AS spentOn, e.ball_count AS ballCount, e.note,
                s.slot_date AS slotDate, nxt.slot_date AS movedToDate
           FROM expenses e
           LEFT JOIN slots s ON s.id = e.slot_id
           LEFT JOIN slots nxt ON nxt.id = s.replaced_by_slot_id
          WHERE e.voided_at IS NULL
          ORDER BY e.spent_on DESC, e.created_at DESC
          LIMIT 100`,
      ),
      ...(admin
        ? [
            stmt(
              db,
              `SELECT (SELECT COUNT(*) FROM app_users WHERE status = 'pending') AS joins,
                      (SELECT COUNT(*) FROM payments WHERE status = 'claimed' AND voided_at IS NULL) AS claims`,
            ),
          ]
        : []),
    ]) as Promise<[{ id: string; name: string; status: "active" | "left" }[], ExpenseRow[], { joins: number; claims: number }[]?]>,
    balancesFor(db, "subscriber"),
    fundSummary(db),
    listSlots(db, 60),
    currentQuarter(db).then((quarter) => quarterSubscription(db, quarter)),
  ]);
  const rows = subscribers
    .map((s) => ({ id: s.id, name: s.name, status: s.status, isMe: s.id === user.subscriberId, ...balanceOf(balances, s.id) }))
    .filter((s) => s.status === "active" || s.balancePaise !== 0)
    .sort((a, b) => b.balancePaise - a.balancePaise || a.name.localeCompare(b.name));
  const pending = admin ? (pendingRows?.[0] ?? { joins: 0, claims: 0 }) : null;

  return c.json({
    today: istToday(),
    me: { subscriberId: user.subscriberId },
    subscribers: rows,
    fund,
    expenses: {
      ground: expenses.filter((e) => e.category === "ground"),
      balls: expenses.filter((e) => e.category === "balls"),
    },
    slots,
    upiConfigured: !!(await getSetting(db, "upi_id")),
    pending: pending ? { joinRequests: pending.joins, paymentClaims: pending.claims } : null,
    subscription,
  });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

r.get("/settings", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const today = istToday();
  const admin = isAdmin(user);
  let joinCode: string | null = null;
  if (admin) {
    joinCode = await getSetting(db, "join_code");
    if (!joinCode) {
      await stmt(
        db,
        "INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('join_code', ?, ?, 'system') ON CONFLICT (key) DO NOTHING",
        randomJoinCode(),
        nowIso(),
      ).run();
      forgetSettings(db);
      joinCode = await getSetting(db, "join_code");
    }
  }
  const upiId = await getSetting(db, "upi_id");
  const payeeName = await getSetting(db, "upi_payee_name");
  const openingPaise = await getSetting(db, "fund_opening_paise");
  // Settings come from the request's memo; the rest are independent, so wait for them together.
  const groundFees = await getGroundFees(db);
  const [internalTeams, quarterFeePaise, matchFeePaise, subscription, feeHistory, slotFeesToMove] = await Promise.all([
    all(db, "SELECT id, name FROM internal_teams ORDER BY sort_order"),
    feeInForce(db, "quarter_fee", today),
    feeInForce(db, "match_fee", today),
    currentQuarter(db).then((quarter) => quarterSubscription(db, quarter)),
    admin
      ? all(
          db,
          `SELECT kind, amount_paise AS amountPaise, effective_from AS effectiveFrom, created_at AS createdAt,
                  created_by AS createdBy
             FROM fee_settings ORDER BY effective_from DESC, created_at DESC`,
        )
      : Promise.resolve([]),
    admin ? slotFeeMismatches(db, groundFees.perSlotPaise) : Promise.resolve([]),
  ]);
  return c.json({
    clubName: (await getSetting(db, "club_name")) ?? "Society Cricket",
    internalTeams,
    quarterFeePaise,
    matchFeePaise,
    groundFees,
    slotFeesToMove,
    subscriptionMode: await getSubscriptionMode(db),
    subscription,
    quarterStartMonth: await getQuarterStartMonth(db),
    upi: upiId && payeeName ? { upiId, payeeName } : null,
    fundOpening:
      openingPaise !== null
        ? { amountPaise: Number(openingPaise), asOfDate: await getSetting(db, "fund_opening_date") }
        : null,
    joinCode,
    feeHistory,
  });
});

r.put("/settings/fees", async (c) => {
  const user = requireAdmin(c);
  const input = await body(
    c,
    z.object({ kind: z.enum(["quarter_fee", "match_fee"]), amountPaise: zPaise, effectiveFrom: zDate }),
  );
  const db = c.env.DB;
  const id = newId();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO fee_settings (id, kind, amount_paise, effective_from, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      input.kind,
      input.amountPaise,
      input.effectiveFrom,
      nowIso(),
      user.email,
    ),
    audit(c, { action: "settings.fee", entity: "fee_setting", entityId: id, after: input }),
  ]);
  return c.json({ ok: true });
});

/** What the ground charges us per slot, and what we quote to outside teams. */
r.put("/settings/ground-fees", async (c) => {
  const user = requireAdmin(c);
  const input = await body(c, z.object({ perSlotPaise: zPaise.nullable(), outsideQuotePaise: zPaise.nullable() }));
  const db = c.env.DB;
  const before = await getGroundFees(db);
  const value = (v: number | null) => (v === null ? "" : String(v));
  // A new ground fee also applies to slots already booked at the old one, from this quarter on.
  const move =
    before.perSlotPaise !== null && input.perSlotPaise !== null
      ? await slotFeeMove(c, before.perSlotPaise, input.perSlotPaise)
      : { statements: [], dates: [], count: 0 };
  await runBatch(db, [
    setSettingStatement(db, "ground_fee_paise", value(input.perSlotPaise), user.email),
    setSettingStatement(db, "outside_ground_fee_paise", value(input.outsideQuotePaise), user.email),
    audit(c, { action: "settings.ground_fees", entity: "settings", entityId: "ground_fees", before, after: input }),
    ...move.statements,
  ]);
  await refreshSharesAfter(c, move.dates);
  return c.json({ ok: true, movedSlots: move.count });
});

/** Move booked slots at another fee (from this quarter on) to the usual ground fee. */
r.post("/settings/ground-fees/apply", async (c) => {
  requireAdmin(c);
  const { fromPaise } = await body(c, z.object({ fromPaise: zPaise }));
  const db = c.env.DB;
  const { perSlotPaise } = await getGroundFees(db);
  if (perSlotPaise === null) throw conflict("no_ground_fee", "Set the ground fee per slot first.");
  const move = await slotFeeMove(c, fromPaise, perSlotPaise);
  if (move.count > 0) {
    await runBatch(db, move.statements);
    await refreshSharesAfter(c, move.dates);
  }
  return c.json({ ok: true, movedSlots: move.count });
});

/** A fixed fee per quarter, or the quarter's booked slots shared equally among subscribers. */
r.put("/settings/subscription-mode", async (c) => {
  const user = requireAdmin(c);
  const { mode } = await body(c, z.object({ mode: z.enum(["fixed", "ground_share"]) }));
  const db = c.env.DB;
  const before = await getSubscriptionMode(db);
  await runBatch(db, [
    setSettingStatement(db, "subscription_mode", mode, user.email),
    audit(c, { action: "settings.subscription_mode", entity: "settings", entityId: "subscription_mode", before: { mode: before }, after: { mode } }),
  ]);
  await refreshSharesAfter(c, [istToday()]);
  return c.json({ ok: true });
});

/**
 * Which months the club's quarters start in. Best set before charging any
 * subscriptions: charges already made keep their quarter. In shared mode every
 * quarter with charges is re-split by its new dates.
 */
r.put("/settings/quarters", async (c) => {
  const user = requireAdmin(c);
  const { startMonth } = await body(c, z.object({ startMonth: z.number().int().min(1).max(3) }));
  const db = c.env.DB;
  const before = await getQuarterStartMonth(db);
  await runBatch(db, [
    setSettingStatement(db, "quarter_start_month", String(startMonth), user.email),
    audit(c, { action: "settings.quarters", entity: "settings", entityId: "quarter_start_month", before: { startMonth: before }, after: { startMonth } }),
  ]);
  const shift = await getQuarterShift(db);
  const charged = await all<{ quarter: string }>(
    db,
    "SELECT DISTINCT quarter FROM charges WHERE kind = 'quarter_fee' AND voided_at IS NULL AND quarter IS NOT NULL",
  );
  await refreshShares(
    db,
    [istToday(), ...charged.map((q) => quarterStart(q.quarter, shift))],
    { id: user.id, email: user.email },
    c.get("ipHash") ?? null,
  );
  return c.json({ ok: true });
});

/** Owner only: where every QR payment goes. */
r.put("/settings/upi", async (c) => {
  const user = requireOwner(c);
  const input = await body(c, z.object({ upiId: zUpiId, payeeName: zName }));
  const db = c.env.DB;
  const before = { upiId: await getSetting(db, "upi_id"), payeeName: await getSetting(db, "upi_payee_name") };
  const payeeName = cleanName(input.payeeName);
  await runBatch(db, [
    setSettingStatement(db, "upi_id", input.upiId.toLowerCase(), user.email),
    setSettingStatement(db, "upi_payee_name", payeeName, user.email),
    audit(c, { action: "settings.upi", entity: "settings", entityId: "upi", before, after: { upiId: input.upiId.toLowerCase(), payeeName } }),
  ]);
  return c.json({ ok: true });
});

/** Owner only: a new join code invalidates the old link. */
r.post("/settings/join-code", async (c) => {
  const user = requireOwner(c);
  await body(c, z.object({}).passthrough());
  const db = c.env.DB;
  const code = randomJoinCode();
  await runBatch(db, [
    setSettingStatement(db, "join_code", code, user.email),
    audit(c, { action: "settings.rotate_join_code", entity: "settings", entityId: "join_code", after: { rotated: true } }),
  ]);
  return c.json({ joinCode: code });
});

r.put("/settings/club", async (c) => {
  const user = requireOwner(c);
  const input = await body(c, z.object({ clubName: zName }));
  const db = c.env.DB;
  const clubName = cleanName(input.clubName);
  const before = await getSetting(db, "club_name");
  await runBatch(db, [
    setSettingStatement(db, "club_name", clubName, user.email),
    audit(c, { action: "settings.club_name", entity: "settings", entityId: "club_name", before, after: clubName }),
  ]);
  return c.json({ ok: true });
});

r.put("/settings/internal-teams/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, z.object({ name: zName }));
  const db = c.env.DB;
  const before = await first<{ name: string }>(db, "SELECT name FROM internal_teams WHERE id = ?", id);
  if (!before) throw notFound("Team");
  const name = cleanName(input.name);
  await runBatch(db, [
    stmt(db, "UPDATE internal_teams SET name = ? WHERE id = ?", name, id),
    audit(c, { action: "settings.team_name", entity: "internal_team", entityId: id, before, after: { name } }),
  ]);
  return c.json({ ok: true });
});

r.put("/settings/fund-opening", async (c) => {
  const user = requireAdmin(c);
  const input = await body(c, z.object({ amountPaise: zPaise, asOfDate: zDate }));
  const db = c.env.DB;
  const before = {
    amountPaise: await getSetting(db, "fund_opening_paise"),
    asOfDate: await getSetting(db, "fund_opening_date"),
  };
  await runBatch(db, [
    setSettingStatement(db, "fund_opening_paise", String(input.amountPaise), user.email),
    setSettingStatement(db, "fund_opening_date", input.asOfDate, user.email),
    audit(c, { action: "settings.fund_opening", entity: "settings", entityId: "fund_opening", before, after: input }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Audit log (admins read; nobody edits)
// ---------------------------------------------------------------------------

r.get("/audit-log", async (c) => {
  requireAdmin(c);
  const q = query(
    c,
    z.object({
      entity: z.string().max(40).optional(),
      search: z.string().max(80).optional(),
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  );
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.entity) {
    where.push("entity = ?");
    params.push(q.entity);
  }
  if (q.search) {
    where.push("(actor_email LIKE ? OR action LIKE ? OR entity_id = ?)");
    params.push(`%${q.search}%`, `%${q.search}%`, q.search);
  }
  if (q.before) {
    where.push("id < ?");
    params.push(q.before);
  }
  const rows = await all<{
    id: number;
    at: string;
    actor_email: string | null;
    action: string;
    entity: string;
    entity_id: string | null;
    before_json: string | null;
    after_json: string | null;
  }>(
    c.env.DB,
    `SELECT id, at, actor_email, action, entity, entity_id, before_json, after_json FROM audit_log
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY id DESC LIMIT ?`,
    ...params,
    q.limit,
  );
  const parse = (s: string | null) => {
    if (s === null) return null;
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return s;
    }
  };
  return c.json({
    entries: rows.map((e) => ({
      id: e.id,
      at: e.at,
      actor: e.actor_email,
      action: e.action,
      entity: e.entity,
      entityId: e.entity_id,
      before: parse(e.before_json),
      after: parse(e.after_json),
    })),
    nextBefore: rows.length === q.limit ? rows[rows.length - 1]?.id ?? null : null,
  });
});

export default r;
