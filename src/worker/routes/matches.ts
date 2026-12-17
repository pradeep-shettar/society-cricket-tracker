import { Hono } from "hono";
import { z } from "zod";
import { istToday, MAX_BULK_SLOTS } from "../../shared/domain";
import type { AppEnv } from "../env";
import { isAdmin, requireActive, requireAdmin } from "../lib/auth";
import { all, audit, feeInForce, first, getGroundFees, getQuarterShift, guardVersion, newId, nowIso, readMany, runBatch, stmt } from "../lib/db";
import { badRequest, conflict, notFound } from "../lib/errors";
import { body, zDate, zId, zOptionalText, zPaise, zReason, zTime, zVersion } from "../lib/validate";
import {
  loadMatchDay,
  syncMatchCharges,
  voidMatchChargesStatement,
  type SlotRow,
} from "../services/matchday";
import { refreshSharesAfter } from "../services/dues";

const r = new Hono<AppEnv>();

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

type SlotDisplay = "played" | "upcoming" | "cancelled" | "needs_update";

export function slotDisplay(slot: Pick<SlotRow, "status" | "slot_date">, today: string): SlotDisplay {
  if (slot.status === "cancelled") return "cancelled";
  if (slot.status === "played") return "played";
  return slot.slot_date < today ? "needs_update" : "upcoming";
}

interface SlotListRow extends SlotRow {
  match_day_id: string | null;
  match_status: string | null;
  ground_paid_paise: number;
  moved_to_date: string | null;
  moved_from_date: string | null;
}

export async function listSlots(db: D1Database, limit = 500) {
  const rows = await all<SlotListRow>(
    db,
    `SELECT s.*,
            m.id AS match_day_id, m.status AS match_status,
            (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e
              WHERE e.category = 'ground' AND e.voided_at IS NULL
                AND (e.slot_id = s.id OR e.slot_id = s.replaces_slot_id)) AS ground_paid_paise,
            nxt.slot_date AS moved_to_date,
            prv.slot_date AS moved_from_date
       FROM slots s
       LEFT JOIN match_days m ON m.slot_id = s.id AND m.voided_at IS NULL
       LEFT JOIN slots nxt ON nxt.id = s.replaced_by_slot_id
       LEFT JOIN slots prv ON prv.id = s.replaces_slot_id
      WHERE s.voided_at IS NULL
      ORDER BY s.slot_date DESC, s.start_time DESC
      LIMIT ?`,
    limit,
  );
  const today = istToday();
  return rows.map((s) => ({
    id: s.id,
    slotDate: s.slot_date,
    startTime: s.start_time,
    endTime: s.end_time,
    ground: s.ground,
    groundFeePaise: s.ground_fee_paise,
    status: s.status,
    display: slotDisplay(s, today),
    cancelReason: s.cancel_reason,
    notes: s.notes,
    movedToDate: s.moved_to_date,
    movedFromDate: s.moved_from_date,
    replacesSlotId: s.replaces_slot_id,
    matchDayId: s.match_day_id,
    matchStatus: s.match_status,
    groundPaidPaise: s.ground_paid_paise,
    version: s.version,
  }));
}

r.get("/slots", async (c) => {
  requireActive(c);
  return c.json({
    slots: await listSlots(c.env.DB),
    groundFees: await getGroundFees(c.env.DB),
    quarterShift: await getQuarterShift(c.env.DB),
  });
});

const slotInput = z.object({
  slotDate: zDate,
  startTime: zTime,
  endTime: zTime.optional().nullable(),
  ground: zOptionalText(80),
  groundFeePaise: zPaise,
  notes: zOptionalText(300),
});

r.post("/slots", async (c) => {
  requireAdmin(c);
  const input = await body(c, slotInput);
  const db = c.env.DB;
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO slots (id, slot_date, start_time, end_time, ground, ground_fee_paise, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.slotDate,
      input.startTime,
      input.endTime ?? null,
      input.ground,
      input.groundFeePaise,
      input.notes,
      now,
      now,
    ),
    audit(c, { action: "slot.create", entity: "slot", entityId: id, after: input }),
  ]);
  await refreshSharesAfter(c, [input.slotDate]);
  return c.json({ id }, 201);
});

const bulkSlotInput = slotInput.omit({ slotDate: true }).extend({
  dates: z
    .array(zDate)
    .min(1, "Pick at least one date.")
    .max(MAX_BULK_SLOTS, `Book at most ${MAX_BULK_SLOTS} slots at a time.`)
    .refine((dates) => new Set(dates).size === dates.length, "The same date is listed twice."),
});

/**
 * Book many slots with the same time, ground and fee (e.g. every Sunday 2 PM).
 * Dates that already have a live slot at that start time are skipped, not
 * duplicated. Everything is one INSERT … SELECT over a JSON list: the Workers
 * free plan allows only 50 queries per request and 100 bound values per query.
 */
r.post("/slots/bulk", async (c) => {
  requireAdmin(c);
  const input = await body(c, bulkSlotInput);
  const db = c.env.DB;
  // A live (not removed, not cancelled) slot on that date at the same start time.
  const liveSlotOn = (dateSql: string) =>
    `s.slot_date = ${dateSql} AND s.start_time = ? AND s.voided_at IS NULL AND s.status <> 'cancelled'`;

  const taken = await all<{ slot_date: string }>(
    db,
    `SELECT DISTINCT s.slot_date FROM slots s JOIN json_each(?) d ON ${liveSlotOn("d.value")}`,
    JSON.stringify(input.dates),
    input.startTime,
  );
  const skipped = taken.map((t) => t.slot_date).sort();
  const toCreate = input.dates
    .filter((d) => !skipped.includes(d))
    .sort()
    .map((slotDate) => ({ id: newId(), slotDate }));
  if (toCreate.length === 0) return c.json({ created: [], skipped });

  const now = nowIso();
  const shared = { startTime: input.startTime, endTime: input.endTime ?? null, ground: input.ground, groundFeePaise: input.groundFeePaise, notes: input.notes };
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO slots (id, slot_date, start_time, end_time, ground, ground_fee_paise, notes, created_at, updated_at)
       SELECT json_extract(r.value, '$.id'), json_extract(r.value, '$.slotDate'), ?, ?, ?, ?, ?, ?, ?
         FROM json_each(?) r
        WHERE NOT EXISTS (SELECT 1 FROM slots s WHERE ${liveSlotOn("json_extract(r.value, '$.slotDate')")})`,
      input.startTime,
      input.endTime ?? null,
      input.ground,
      input.groundFeePaise,
      input.notes,
      now,
      now,
      JSON.stringify(toCreate),
      input.startTime,
    ),
    audit(c, { action: "slot.bulk_create", entity: "slot", after: { ...shared, slots: toCreate } }),
  ]);
  await refreshSharesAfter(c, toCreate.map((s) => s.slotDate));
  return c.json({ created: toCreate, skipped }, 201);
});

r.put("/slots/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, slotInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const before = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ? AND voided_at IS NULL", id);
  if (!before) throw notFound("Slot");
  if (before.status === "cancelled") throw conflict("cancelled", "A cancelled slot can't be edited.");

  const statements: D1PreparedStatement[] = [
    guardVersion(db, "slots", id, input.version),
    stmt(
      db,
      `UPDATE slots SET slot_date = ?, start_time = ?, end_time = ?, ground = ?, ground_fee_paise = ?, notes = ?,
              updated_at = ?, version = version + 1 WHERE id = ?`,
      input.slotDate,
      input.startTime,
      input.endTime ?? null,
      input.ground,
      input.groundFeePaise,
      input.notes,
      nowIso(),
      id,
    ),
  ];

  const md = await first<{ id: string; quoted_ground_fee_paise: number | null }>(
    db,
    "SELECT id, quoted_ground_fee_paise FROM match_days WHERE slot_id = ? AND voided_at IS NULL",
    id,
  );
  // A quote that was simply the slot's fee follows the slot; a separate quote (e.g. ₹5,000) stays.
  const quoteBefore = md?.quoted_ground_fee_paise ?? null;
  const quote = quoteBefore === before.ground_fee_paise ? input.groundFeePaise : quoteBefore;
  if (md && quote !== quoteBefore) {
    statements.push(stmt(db, "UPDATE match_days SET quoted_ground_fee_paise = ? WHERE id = ?", quote, md.id));
  }

  // A played match follows its slot: recalculate shares and charges.
  if (before.status === "played") {
    if (input.slotDate > istToday()) throw badRequest("A played slot can't move to a future date.");
    const full = md ? await loadMatchDay(db, md.id) : null;
    if (full) {
      const { statements: sync, sharePaise } = await syncMatchCharges(db, {
        matchDayId: full.matchDay.id,
        slotDate: input.slotDate,
        groundFeePaise: quote ?? input.groundFeePaise,
        teamCount: full.teams.length,
        outsideTeamIds: full.teams.flatMap((t) => (t.outside_team_id ? [t.outside_team_id] : [])),
        guestPlayerIds: full.guests.map((g) => g.player_id),
        matchFeePaise: full.matchDay.match_fee_paise ?? 0,
        actorEmail: user.email,
      });
      statements.push(
        stmt(db, "UPDATE match_day_teams SET share_paise = ? WHERE match_day_id = ?", sharePaise, full.matchDay.id),
        ...sync,
      );
    }
  }
  statements.push(
    audit(c, {
      action: "slot.update",
      entity: "slot",
      entityId: id,
      before: {
        slotDate: before.slot_date,
        startTime: before.start_time,
        endTime: before.end_time,
        ground: before.ground,
        groundFeePaise: before.ground_fee_paise,
        notes: before.notes,
      },
      after: input,
    }),
  );
  await runBatch(db, statements);
  await refreshSharesAfter(c, [before.slot_date, input.slotDate]);
  return c.json({ ok: true });
});

/** The ground cancels and gives a new slot: same fee and payment carry over. */
r.post("/slots/:id/cancel", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(
    c,
    z.object({
      newSlotDate: zDate,
      newStartTime: zTime,
      newEndTime: zTime.optional().nullable(),
      reason: z.string().trim().min(3).max(200),
      version: zVersion,
    }),
  );
  const db = c.env.DB;
  const slot = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ? AND voided_at IS NULL", id);
  if (!slot) throw notFound("Slot");
  if (slot.status !== "booked") throw conflict("not_booked", "Only a booked slot that hasn't been played can be cancelled.");
  const newId_ = newId();
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "slots", id, input.version),
    stmt(
      db,
      `INSERT INTO slots (id, slot_date, start_time, end_time, ground, ground_fee_paise, replaces_slot_id, notes,
                          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId_,
      input.newSlotDate,
      input.newStartTime,
      input.newEndTime ?? null,
      slot.ground,
      slot.ground_fee_paise,
      id,
      slot.notes,
      now,
      now,
    ),
    stmt(
      db,
      `UPDATE slots SET status = 'cancelled', replaced_by_slot_id = ?, cancel_reason = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      newId_,
      input.reason,
      now,
      id,
    ),
    stmt(
      db,
      `UPDATE match_days SET slot_id = ?, updated_at = ?, version = version + 1
        WHERE slot_id = ? AND voided_at IS NULL AND status = 'scheduled'`,
      newId_,
      now,
      id,
    ),
    audit(c, {
      action: "slot.cancel_and_replace",
      entity: "slot",
      entityId: id,
      before: { slotDate: slot.slot_date, startTime: slot.start_time, status: "booked" },
      after: { status: "cancelled", reason: input.reason, newSlotId: newId_, newSlotDate: input.newSlotDate, newStartTime: input.newStartTime },
    }),
  ]);
  await refreshSharesAfter(c, [slot.slot_date, input.newSlotDate]);
  return c.json({ id: newId_ }, 201);
});

r.delete("/slots/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const slot = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ? AND voided_at IS NULL", id);
  if (!slot) throw notFound("Slot");
  const md = await first(db, "SELECT 1 FROM match_days WHERE slot_id = ? AND voided_at IS NULL", id);
  const paid = await first(db, "SELECT 1 FROM expenses WHERE slot_id = ? AND voided_at IS NULL", id);
  if (md || paid) {
    throw conflict("in_use", "This slot has a match day or a ground payment. Remove those first.");
  }
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE slots SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1 WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "slot.void", entity: "slot", entityId: id, before: { slotDate: slot.slot_date }, after: { reason } }),
  ]);
  await refreshSharesAfter(c, [slot.slot_date]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Match days
// ---------------------------------------------------------------------------

const matchInput = z.object({
  slotId: zId,
  internalTeamIds: z.array(zId).max(10),
  outsideTeamIds: z.array(zId).max(10),
  guests: z.array(z.object({ playerId: zId, internalTeamId: zId })).max(60),
  notes: zOptionalText(300),
  /** Ground fee quoted to outside teams for this match. Left out, it comes from Settings. */
  outsideQuotePaise: zPaise.optional(),
});
type MatchInput = z.infer<typeof matchInput>;

/**
 * The fee outside teams share for this match day: what the admin typed, else
 * what was quoted before, else Settings, else the slot's own fee. Null when no
 * outside team plays. The slot keeps its real fee either way.
 */
async function outsideQuote(db: D1Database, slot: SlotRow, outsideTeamCount: number, typed: number | undefined, before: number | null) {
  if (outsideTeamCount === 0) return null;
  if (typed !== undefined) return typed;
  if (before !== null) return before;
  return (await getGroundFees(db)).outsideQuotePaise ?? slot.ground_fee_paise;
}

/** The fee split into team shares: the quote when outside teams play, else the slot fee. */
const feeToSplit = (slot: SlotRow, quoted: number | null) => quoted ?? slot.ground_fee_paise;

async function checkComposition(db: D1Database, input: MatchInput) {
  const unique = (xs: string[]) => new Set(xs).size === xs.length;
  if (!unique(input.internalTeamIds) || !unique(input.outsideTeamIds)) throw badRequest("A team is listed twice.");
  if (!unique(input.guests.map((g) => g.playerId))) throw badRequest("A guest is listed twice.");
  if (input.internalTeamIds.length < 1) throw badRequest("Pick at least one of our own teams.");
  if (input.internalTeamIds.length + input.outsideTeamIds.length < 2) {
    throw badRequest("A match day needs at least two teams.");
  }
  const internal = await all<{ id: string }>(db, "SELECT id FROM internal_teams");
  const internalIds = new Set(internal.map((t) => t.id));
  for (const id of input.internalTeamIds) if (!internalIds.has(id)) throw badRequest("Unknown team.");
  for (const id of input.outsideTeamIds) {
    if (!(await first(db, "SELECT 1 FROM outside_teams WHERE id = ? AND voided_at IS NULL", id))) {
      throw badRequest("Unknown outside team.");
    }
  }
  const playing = new Set(input.internalTeamIds);
  for (const g of input.guests) {
    if (!playing.has(g.internalTeamId)) throw badRequest("A guest must play for one of our teams in this match.");
    if (!(await first(db, "SELECT 1 FROM unsubscribed_players WHERE id = ? AND voided_at IS NULL", g.playerId))) {
      throw badRequest("Unknown unsubscribed player.");
    }
  }
}

function compositionStatements(db: D1Database, matchDayId: string, input: MatchInput, sharePaise: number | null, feePaise: number | null) {
  return [
    stmt(db, "DELETE FROM match_day_teams WHERE match_day_id = ?", matchDayId),
    stmt(db, "DELETE FROM match_day_guests WHERE match_day_id = ?", matchDayId),
    ...input.internalTeamIds.map((t) =>
      stmt(
        db,
        "INSERT INTO match_day_teams (id, match_day_id, internal_team_id, share_paise) VALUES (?, ?, ?, ?)",
        newId(),
        matchDayId,
        t,
        sharePaise,
      ),
    ),
    ...input.outsideTeamIds.map((t) =>
      stmt(
        db,
        "INSERT INTO match_day_teams (id, match_day_id, outside_team_id, share_paise) VALUES (?, ?, ?, ?)",
        newId(),
        matchDayId,
        t,
        sharePaise,
      ),
    ),
    ...input.guests.map((g) =>
      stmt(
        db,
        "INSERT INTO match_day_guests (id, match_day_id, player_id, internal_team_id, fee_paise) VALUES (?, ?, ?, ?, ?)",
        newId(),
        matchDayId,
        g.playerId,
        g.internalTeamId,
        feePaise,
      ),
    ),
  ];
}

r.get("/match-days", async (c) => {
  requireActive(c);
  const db = c.env.DB;
  // Match days, their teams and guest counts in one round trip.
  const [rows, teams, guestCounts] = (await readMany(db, [
    stmt(
      db,
      `SELECT m.id, m.status, m.match_fee_paise, m.version, s.id AS slot_id, s.slot_date, s.start_time, s.end_time,
              s.ground, s.ground_fee_paise
         FROM match_days m JOIN slots s ON s.id = m.slot_id
        WHERE m.voided_at IS NULL
        ORDER BY s.slot_date DESC, s.start_time DESC`,
    ),
    stmt(
      db,
      `SELECT mt.match_day_id, COALESCE(it.name, ot.name) AS name, mt.outside_team_id IS NOT NULL AS outside
         FROM match_day_teams mt
         LEFT JOIN internal_teams it ON it.id = mt.internal_team_id
         LEFT JOIN outside_teams ot ON ot.id = mt.outside_team_id
        ORDER BY outside, it.sort_order, ot.name`,
    ),
    stmt(db, "SELECT match_day_id, COUNT(*) AS n FROM match_day_guests GROUP BY match_day_id"),
  ])) as [
    {
      id: string;
      status: string;
      match_fee_paise: number | null;
      version: number;
      slot_id: string;
      slot_date: string;
      start_time: string;
      end_time: string | null;
      ground: string | null;
      ground_fee_paise: number;
    }[],
    { match_day_id: string; name: string; outside: number }[],
    { match_day_id: string; n: number }[],
  ];
  return c.json({
    matchDays: rows.map((m) => ({
      id: m.id,
      status: m.status,
      version: m.version,
      slotId: m.slot_id,
      slotDate: m.slot_date,
      startTime: m.start_time,
      endTime: m.end_time,
      ground: m.ground,
      groundFeePaise: m.ground_fee_paise,
      matchFeePaise: m.match_fee_paise,
      teams: teams.filter((t) => t.match_day_id === m.id).map((t) => ({ name: t.name, outside: !!t.outside })),
      guestCount: guestCounts.find((g) => g.match_day_id === m.id)?.n ?? 0,
    })),
  });
});

r.get("/match-days/:id", async (c) => {
  const user = requireActive(c);
  const db = c.env.DB;
  const full = await loadMatchDay(db, c.req.param("id"));
  if (!full) throw notFound("Match day");
  const { matchDay, slot, teams, guests } = full;
  const admin = isAdmin(user);
  const currentMatchFee = await feeInForce(db, "match_fee", slot.slot_date);
  const charges = await all(
    db,
    `SELECT c.id, c.payer_type AS payerType, c.payer_id AS payerId, c.kind, c.amount_paise AS amountPaise,
            COALESCE(ot.name, p.name) AS payerName
       FROM charges c
       LEFT JOIN outside_teams ot ON c.payer_type = 'outside_team' AND ot.id = c.payer_id
       LEFT JOIN unsubscribed_players p ON c.payer_type = 'unsubscribed_player' AND p.id = c.payer_id
      WHERE c.match_day_id = ? AND c.voided_at IS NULL`,
    matchDay.id,
  );
  return c.json({
    id: matchDay.id,
    status: matchDay.status,
    version: matchDay.version,
    notes: matchDay.notes,
    playedAt: matchDay.played_at,
    matchFeePaise: matchDay.match_fee_paise,
    currentMatchFeePaise: currentMatchFee,
    outsideQuotePaise: matchDay.quoted_ground_fee_paise,
    slot: {
      id: slot.id,
      slotDate: slot.slot_date,
      startTime: slot.start_time,
      endTime: slot.end_time,
      ground: slot.ground,
      groundFeePaise: slot.ground_fee_paise,
      status: slot.status,
    },
    teams: teams.map((t) => ({
      id: t.internal_team_id ?? t.outside_team_id,
      kind: t.internal_team_id ? "internal" : "outside",
      name: t.name,
      sharePaise: t.share_paise,
    })),
    guests: guests.map((g) => ({
      playerId: g.player_id,
      name: g.name,
      phoneLast4: admin && g.phone ? g.phone.slice(-4) : null,
      internalTeamId: g.internal_team_id,
      teamName: g.team_name,
      feePaise: g.fee_paise,
    })),
    charges,
  });
});

r.post("/match-days", async (c) => {
  requireAdmin(c);
  const input = await body(c, matchInput);
  const db = c.env.DB;
  const slot = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ? AND voided_at IS NULL", input.slotId);
  if (!slot) throw notFound("Slot");
  if (slot.status !== "booked") throw conflict("slot_not_open", "Pick a booked slot that hasn't been played or cancelled.");
  await checkComposition(db, input);
  const quoted = await outsideQuote(db, slot, input.outsideTeamIds.length, input.outsideQuotePaise, null);
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      "INSERT INTO match_days (id, slot_id, notes, quoted_ground_fee_paise, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      input.slotId,
      input.notes,
      quoted,
      now,
      now,
    ),
    ...compositionStatements(db, id, input, null, null),
    audit(c, { action: "match_day.create", entity: "match_day", entityId: id, after: { ...input, outsideQuotePaise: quoted } }),
  ]);
  return c.json({ id, outsideQuotePaise: quoted }, 201);
});

r.put("/match-days/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, matchInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const full = await loadMatchDay(db, id);
  if (!full) throw notFound("Match day");
  await checkComposition(db, input);
  const played = full.matchDay.status === "played";
  let slot = full.slot;
  if (input.slotId !== full.slot.id) {
    if (played) throw conflict("played", "A played match day can't move to another slot.");
    const other = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ? AND voided_at IS NULL", input.slotId);
    if (!other || other.status !== "booked") throw conflict("slot_not_open", "Pick a booked slot.");
    slot = other;
  }

  const quoted = await outsideQuote(db, slot, input.outsideTeamIds.length, input.outsideQuotePaise, full.matchDay.quoted_ground_fee_paise);
  const statements: D1PreparedStatement[] = [
    guardVersion(db, "match_days", id, input.version),
    stmt(
      db,
      `UPDATE match_days SET slot_id = ?, notes = ?, quoted_ground_fee_paise = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      input.slotId,
      input.notes,
      quoted,
      nowIso(),
      id,
    ),
  ];
  if (played) {
    const teamCount = input.internalTeamIds.length + input.outsideTeamIds.length;
    const feePaise = full.matchDay.match_fee_paise ?? 0;
    const { statements: sync, sharePaise } = await syncMatchCharges(db, {
      matchDayId: id,
      slotDate: slot.slot_date,
      groundFeePaise: feeToSplit(slot, quoted),
      teamCount,
      outsideTeamIds: input.outsideTeamIds,
      guestPlayerIds: input.guests.map((g) => g.playerId),
      matchFeePaise: feePaise,
      actorEmail: user.email,
    });
    statements.push(...compositionStatements(db, id, input, sharePaise, feePaise), ...sync);
  } else {
    statements.push(...compositionStatements(db, id, input, null, null));
  }
  statements.push(
    audit(c, {
      action: "match_day.update",
      entity: "match_day",
      entityId: id,
      before: {
        slotId: full.slot.id,
        teams: full.teams.map((t) => t.internal_team_id ?? t.outside_team_id),
        guests: full.guests.map((g) => ({ playerId: g.player_id, internalTeamId: g.internal_team_id })),
        notes: full.matchDay.notes,
        outsideQuotePaise: full.matchDay.quoted_ground_fee_paise,
      },
      after: { ...input, outsideQuotePaise: quoted },
    }),
  );
  await runBatch(db, statements);
  return c.json({ ok: true, outsideQuotePaise: quoted });
});

/** Splits the ground fee and raises outside-team and guest charges. */
r.post("/match-days/:id/played", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { version } = await body(c, z.object({ version: zVersion }));
  const db = c.env.DB;
  const full = await loadMatchDay(db, id);
  if (!full) throw notFound("Match day");
  const { matchDay, slot, teams, guests } = full;
  if (matchDay.status === "played") throw conflict("already_played", "This match day is already marked played.");
  if (slot.status !== "booked") throw conflict("slot_not_open", "The slot for this match day isn't open.");
  if (slot.slot_date > istToday()) throw conflict("future", "A match day can be marked played on or after its date.");
  if (teams.length < 2) throw conflict("teams", "A match day needs at least two teams.");

  const fee = await feeInForce(db, "match_fee", slot.slot_date);
  if (guests.length > 0 && fee === null) {
    throw conflict("match_fee_not_set", "Set the match fee in Settings before marking a match with guests as played.");
  }
  const feePaise = fee ?? 0;
  const outsideCount = teams.filter((t) => t.outside_team_id).length;
  const quoted = await outsideQuote(db, slot, outsideCount, undefined, matchDay.quoted_ground_fee_paise);
  const { statements: sync, sharePaise } = await syncMatchCharges(db, {
    matchDayId: id,
    slotDate: slot.slot_date,
    groundFeePaise: feeToSplit(slot, quoted),
    teamCount: teams.length,
    outsideTeamIds: teams.flatMap((t) => (t.outside_team_id ? [t.outside_team_id] : [])),
    guestPlayerIds: guests.map((g) => g.player_id),
    matchFeePaise: feePaise,
    actorEmail: user.email,
  });
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "match_days", id, version),
    stmt(
      db,
      `UPDATE match_days SET status = 'played', match_fee_paise = ?, quoted_ground_fee_paise = ?, played_at = ?,
              updated_at = ?, version = version + 1 WHERE id = ?`,
      feePaise,
      quoted,
      now,
      now,
      id,
    ),
    stmt(db, "UPDATE slots SET status = 'played', updated_at = ?, version = version + 1 WHERE id = ?", now, slot.id),
    stmt(db, "UPDATE match_day_teams SET share_paise = ? WHERE match_day_id = ?", sharePaise, id),
    stmt(db, "UPDATE match_day_guests SET fee_paise = ? WHERE match_day_id = ?", feePaise, id),
    ...sync,
    audit(c, {
      action: "match_day.mark_played",
      entity: "match_day",
      entityId: id,
      before: { status: "scheduled" },
      after: {
        status: "played",
        groundFeePaise: slot.ground_fee_paise,
        outsideQuotePaise: quoted,
        teams: teams.length,
        sharePaise,
        matchFeePaise: feePaise,
        guests: guests.length,
      },
    }),
  ]);
  return c.json({ ok: true, sharePaise, matchFeePaise: feePaise });
});

r.delete("/match-days/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, zReason.extend({ version: zVersion }));
  const db = c.env.DB;
  const full = await loadMatchDay(db, id);
  if (!full) throw notFound("Match day");
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "match_days", id, input.version),
    stmt(
      db,
      `UPDATE match_days SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      input.reason,
      now,
      id,
    ),
    voidMatchChargesStatement(db, id, user.email),
    stmt(
      db,
      "UPDATE slots SET status = 'booked', updated_at = ?, version = version + 1 WHERE id = ? AND status = 'played'",
      now,
      full.slot.id,
    ),
    audit(c, {
      action: "match_day.void",
      entity: "match_day",
      entityId: id,
      before: { status: full.matchDay.status, slotDate: full.slot.slot_date },
      after: { reason: input.reason },
    }),
  ]);
  return c.json({ ok: true });
});

export default r;
