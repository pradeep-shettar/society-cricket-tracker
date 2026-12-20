import { groundShare } from "../../shared/domain";
import { all, first, newId, nowIso, stmt } from "../lib/db";

export interface SlotRow {
  id: string;
  slot_date: string;
  start_time: string;
  end_time: string | null;
  ground: string | null;
  ground_fee_paise: number;
  status: "booked" | "played" | "cancelled";
  replaces_slot_id: string | null;
  replaced_by_slot_id: string | null;
  cancel_reason: string | null;
  notes: string | null;
  version: number;
  voided_at: string | null;
}

export interface MatchDayRow {
  id: string;
  slot_id: string;
  status: "scheduled" | "played";
  match_fee_paise: number | null;
  /** Ground fee quoted to outside teams for this match (null when none play). */
  quoted_ground_fee_paise: number | null;
  played_at: string | null;
  notes: string | null;
  version: number;
  voided_at: string | null;
}

export interface TeamEntry {
  id: string;
  internal_team_id: string | null;
  outside_team_id: string | null;
  share_paise: number | null;
  name: string;
}

export interface GuestEntry {
  id: string;
  player_id: string;
  internal_team_id: string;
  fee_paise: number | null;
  name: string;
  phone: string | null;
  team_name: string;
}

export interface MatchDayFull {
  matchDay: MatchDayRow;
  slot: SlotRow;
  teams: TeamEntry[];
  guests: GuestEntry[];
}

export async function loadMatchDay(db: D1Database, id: string): Promise<MatchDayFull | null> {
  const matchDay = await first<MatchDayRow>(
    db,
    "SELECT * FROM match_days WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!matchDay) return null;
  const slot = await first<SlotRow>(db, "SELECT * FROM slots WHERE id = ?", matchDay.slot_id);
  if (!slot) return null;
  const teams = await all<TeamEntry>(
    db,
    `SELECT mt.id, mt.internal_team_id, mt.outside_team_id, mt.share_paise,
            COALESCE(it.name, ot.name) AS name
       FROM match_day_teams mt
       LEFT JOIN internal_teams it ON it.id = mt.internal_team_id
       LEFT JOIN outside_teams ot ON ot.id = mt.outside_team_id
      WHERE mt.match_day_id = ?
      ORDER BY mt.internal_team_id IS NULL, it.sort_order, ot.name`,
    id,
  );
  const guests = await all<GuestEntry>(
    db,
    `SELECT g.id, g.player_id, g.internal_team_id, g.fee_paise, p.name, p.phone, it.name AS team_name
       FROM match_day_guests g
       JOIN unsubscribed_players p ON p.id = g.player_id
       JOIN internal_teams it ON it.id = g.internal_team_id
      WHERE g.match_day_id = ?
      ORDER BY it.sort_order, p.name`,
    id,
  );
  return { matchDay, slot, teams, guests };
}

export interface ExistingCharge {
  id: string;
  payer_type: string;
  payer_id: string;
  kind: string;
  amount_paise: number;
  charge_date: string;
}

interface DesiredCharge {
  payerType: "outside_team" | "unsubscribed_player";
  payerId: string;
  kind: "ground_share" | "match_fee";
  amountPaise: number;
}

/**
 * Statements that make a played match's charges match its current teams,
 * guests, ground fee and match fee. Unchanged charges are left alone;
 * changed or removed ones are voided and replaced, so history stays intact.
 */
export async function syncMatchCharges(
  db: D1Database,
  input: {
    matchDayId: string;
    slotDate: string;
    groundFeePaise: number;
    teamCount: number;
    outsideTeamIds: string[];
    guestPlayerIds: string[];
    matchFeePaise: number;
    actorEmail: string | null;
    /** The match day's live charges, when the caller has already read them. */
    existing?: ExistingCharge[];
  },
): Promise<{ statements: D1PreparedStatement[]; sharePaise: number }> {
  const sharePaise = groundShare(input.groundFeePaise, input.teamCount);
  const desired: DesiredCharge[] = [
    ...input.outsideTeamIds.map((id) => ({
      payerType: "outside_team" as const,
      payerId: id,
      kind: "ground_share" as const,
      amountPaise: sharePaise,
    })),
    ...input.guestPlayerIds.map((id) => ({
      payerType: "unsubscribed_player" as const,
      payerId: id,
      kind: "match_fee" as const,
      amountPaise: input.matchFeePaise,
    })),
  ];
  const existing =
    input.existing ??
    (await all<ExistingCharge>(
      db,
      `SELECT id, payer_type, payer_id, kind, amount_paise, charge_date FROM charges
        WHERE match_day_id = ? AND voided_at IS NULL`,
      input.matchDayId,
    ));

  const key = (t: string, id: string, k: string) => `${t}|${id}|${k}`;
  const desiredByKey = new Map(desired.map((d) => [key(d.payerType, d.payerId, d.kind), d]));
  const keep = new Set<string>();
  const statements: D1PreparedStatement[] = [];
  const now = nowIso();

  for (const row of existing) {
    const k = key(row.payer_type, row.payer_id, row.kind);
    const want = desiredByKey.get(k);
    if (want && want.amountPaise === row.amount_paise && row.charge_date === input.slotDate) {
      keep.add(k);
      continue;
    }
    statements.push(
      stmt(
        db,
        `UPDATE charges SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
          WHERE id = ?`,
        now,
        input.actorEmail,
        want ? "recalculated after a match day change" : "removed from the match day",
        now,
        row.id,
      ),
    );
  }
  for (const d of desired) {
    const k = key(d.payerType, d.payerId, d.kind);
    if (keep.has(k)) continue;
    statements.push(
      stmt(
        db,
        `INSERT INTO charges (id, payer_type, payer_id, kind, match_day_id, amount_paise, charge_date,
                              created_at, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        d.payerType,
        d.payerId,
        d.kind,
        input.matchDayId,
        d.amountPaise,
        input.slotDate,
        now,
        input.actorEmail,
        now,
      ),
    );
  }
  return { statements, sharePaise };
}

/** Void every charge of a match day (used when the match day itself is voided). */
export function voidMatchChargesStatement(db: D1Database, matchDayId: string, actorEmail: string | null) {
  const now = nowIso();
  return stmt(
    db,
    `UPDATE charges SET voided_at = ?, voided_by = ?, void_reason = 'match day voided', updated_at = ?,
            version = version + 1
      WHERE match_day_id = ? AND voided_at IS NULL`,
    now,
    actorEmail,
    now,
    matchDayId,
  );
}
