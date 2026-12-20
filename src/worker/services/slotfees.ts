import type { Context } from "hono";
import { istToday, quarterOf, quarterStart } from "../../shared/domain";
import type { AppEnv } from "../env";
import { all, audit, getQuarterShift, nowIso, readMany, stmt } from "../lib/db";
import { type ExistingCharge, type MatchDayRow, type SlotRow, syncMatchCharges } from "./matchday";

/** Booked and played slots count from the first day of the current quarter. */
async function fromDate(db: D1Database) {
  const shift = await getQuarterShift(db);
  return quarterStart(quarterOf(istToday(), shift), shift);
}

export interface SlotFeeMove {
  statements: D1PreparedStatement[];
  /** Dates of the slots that move, so their quarters' shares can be re-split. */
  dates: string[];
  count: number;
}

/**
 * Move every booked or played slot from the start of this quarter on that is
 * at `fromPaise` to `toPaise`, exactly as editing each slot would: a match's
 * quote that was simply the slot fee follows it, and a played match re-splits
 * its charges. Earlier quarters are left alone. Reads take a fixed number of
 * queries however many slots move; the caller runs the statements in one
 * batch and then re-splits shares for `dates`.
 */
export async function slotFeeMove(c: Context<AppEnv>, fromPaise: number, toPaise: number): Promise<SlotFeeMove> {
  const db = c.env.DB;
  const none: SlotFeeMove = { statements: [], dates: [], count: 0 };
  if (fromPaise === toPaise) return none;
  const slots = await all<SlotRow>(
    db,
    `SELECT * FROM slots
      WHERE voided_at IS NULL AND status != 'cancelled' AND ground_fee_paise = ? AND slot_date >= ?
      ORDER BY slot_date, start_time`,
    fromPaise,
    await fromDate(db),
  );
  if (slots.length === 0) return none;

  const ids = JSON.stringify(slots.map((s) => s.id));
  const inSlots = "md.voided_at IS NULL AND md.slot_id IN (SELECT value FROM json_each(?))";
  const [matchDays, teams, guests, charges] = (await readMany(db, [
    stmt(db, `SELECT md.* FROM match_days md WHERE ${inSlots}`, ids),
    stmt(
      db,
      `SELECT mt.match_day_id, mt.outside_team_id FROM match_day_teams mt
         JOIN match_days md ON md.id = mt.match_day_id WHERE ${inSlots}`,
      ids,
    ),
    stmt(
      db,
      `SELECT g.match_day_id, g.player_id FROM match_day_guests g
         JOIN match_days md ON md.id = g.match_day_id WHERE ${inSlots}`,
      ids,
    ),
    stmt(
      db,
      `SELECT ch.id, ch.match_day_id, ch.payer_type, ch.payer_id, ch.kind, ch.amount_paise, ch.charge_date
         FROM charges ch JOIN match_days md ON md.id = ch.match_day_id
        WHERE ch.voided_at IS NULL AND ${inSlots}`,
      ids,
    ),
  ])) as [
    MatchDayRow[],
    { match_day_id: string; outside_team_id: string | null }[],
    { match_day_id: string; player_id: string }[],
    (ExistingCharge & { match_day_id: string })[],
  ];

  const now = nowIso();
  const user = c.get("user");
  const statements: D1PreparedStatement[] = [
    stmt(
      db,
      "UPDATE slots SET ground_fee_paise = ?, updated_at = ?, version = version + 1 WHERE id IN (SELECT value FROM json_each(?))",
      toPaise,
      now,
      ids,
    ),
  ];
  // A quote that was simply the slot's fee follows the slot; a separate quote (e.g. ₹5,000) stays.
  const following = matchDays.filter((md) => md.quoted_ground_fee_paise === fromPaise);
  if (following.length > 0) {
    statements.push(
      stmt(
        db,
        "UPDATE match_days SET quoted_ground_fee_paise = ? WHERE id IN (SELECT value FROM json_each(?))",
        toPaise,
        JSON.stringify(following.map((md) => md.id)),
      ),
    );
  }

  // A played match follows its slot: re-split its teams' shares and its charges.
  const slotById = new Map(slots.map((s) => [s.id, s]));
  for (const md of matchDays) {
    const slot = slotById.get(md.slot_id);
    if (!slot || slot.status !== "played") continue;
    const quote = md.quoted_ground_fee_paise;
    if (quote !== null && quote !== fromPaise) continue; // split from its own quote, which hasn't changed
    const mine = <T extends { match_day_id: string }>(rows: T[]) => rows.filter((r) => r.match_day_id === md.id);
    const mdTeams = mine(teams);
    const { statements: sync, sharePaise } = await syncMatchCharges(db, {
      matchDayId: md.id,
      slotDate: slot.slot_date,
      groundFeePaise: toPaise,
      teamCount: mdTeams.length,
      outsideTeamIds: mdTeams.flatMap((t) => (t.outside_team_id ? [t.outside_team_id] : [])),
      guestPlayerIds: mine(guests).map((g) => g.player_id),
      matchFeePaise: md.match_fee_paise ?? 0,
      actorEmail: user?.email ?? null,
      existing: mine(charges),
    });
    statements.push(stmt(db, "UPDATE match_day_teams SET share_paise = ? WHERE match_day_id = ?", sharePaise, md.id), ...sync);
  }

  const dates = slots.map((s) => s.slot_date);
  statements.push(
    audit(c, {
      action: "slot.fee_change",
      entity: "slot",
      entityId: null,
      before: { groundFeePaise: fromPaise, slotDates: dates },
      after: { groundFeePaise: toPaise },
    }),
  );
  return { statements, dates, count: slots.length };
}

/** Fees of booked slots from this quarter on that differ from the usual fee, for Settings to offer to move. */
export async function slotFeeMismatches(db: D1Database, perSlotPaise: number | null) {
  if (perSlotPaise === null) return [];
  return all<{ feePaise: number; count: number; firstDate: string }>(
    db,
    `SELECT ground_fee_paise AS feePaise, COUNT(*) AS count, MIN(slot_date) AS firstDate FROM slots
      WHERE voided_at IS NULL AND status != 'cancelled' AND slot_date >= ? AND ground_fee_paise != ?
      GROUP BY ground_fee_paise ORDER BY count DESC`,
    await fromDate(db),
    perSlotPaise,
  );
}
