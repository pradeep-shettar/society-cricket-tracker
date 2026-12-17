import { balanceSummary, quarterFeeStatus, type BalanceSummary, type PayerType, type QuarterFee } from "../../shared/domain";
import { all, first, getSetting, readMany, stmt } from "../lib/db";

const ZERO: PayerBalance = { owedPaise: 0, paidPaise: 0, balancePaise: 0, balanceStatus: "none" };

export type PayerBalance = BalanceSummary & { quarterFee?: QuarterFee };

/**
 * Balance and colour for every payer of one type (or one payer). Pass a
 * quarter to also learn whether each payer has paid that quarter's subscription.
 */
export async function balancesFor(
  db: D1Database,
  payerType: PayerType,
  payerId?: string,
  quarter?: string,
): Promise<Map<string, PayerBalance>> {
  const filter = payerId ? "AND payer_id = ?" : "";
  const params = payerId ? [payerType, payerId] : [payerType];
  // Charges and payments in one round trip.
  const [charges, payments] = (await readMany(db, [
    stmt(
      db,
      `SELECT payer_id, amount_paise, charge_date, created_at, kind, quarter FROM charges
        WHERE payer_type = ? AND voided_at IS NULL ${filter}`,
      ...params,
    ),
    stmt(
      db,
      `SELECT payer_id, SUM(amount_paise) AS paid FROM payments
        WHERE payer_type = ? AND voided_at IS NULL AND status = 'confirmed' ${filter}
        GROUP BY payer_id`,
      ...params,
    ),
  ])) as [
    { payer_id: string; amount_paise: number; charge_date: string; created_at: string; kind: string; quarter: string | null }[],
    { payer_id: string; paid: number }[],
  ];

  type Charge = { amountPaise: number; chargeDate: string; createdAt: string; kind: string; quarter: string | null };
  const chargesBy = new Map<string, Charge[]>();
  for (const c of charges) {
    const list = chargesBy.get(c.payer_id) ?? [];
    list.push({ amountPaise: c.amount_paise, chargeDate: c.charge_date, createdAt: c.created_at, kind: c.kind, quarter: c.quarter });
    chargesBy.set(c.payer_id, list);
  }
  const paidBy = new Map(payments.map((p) => [p.payer_id, p.paid]));
  const ids = new Set([...chargesBy.keys(), ...paidBy.keys()]);
  const result = new Map<string, PayerBalance>();
  for (const id of ids) {
    const list = chargesBy.get(id) ?? [];
    const paid = paidBy.get(id) ?? 0;
    result.set(id, {
      ...balanceSummary(list, paid),
      ...(quarter ? { quarterFee: quarterFeeStatus(list, paid, quarter) } : {}),
    });
  }
  return result;
}

export const balanceOf = (map: Map<string, PayerBalance>, id: string): PayerBalance => map.get(id) ?? ZERO;

export async function payerName(db: D1Database, payerType: PayerType, payerId: string): Promise<string | null> {
  const table =
    payerType === "subscriber" ? "subscribers" : payerType === "outside_team" ? "outside_teams" : "unsubscribed_players";
  const row = await first<{ name: string }>(
    db,
    `SELECT name FROM ${table} WHERE id = ? AND voided_at IS NULL`,
    payerId,
  );
  return row?.name ?? null;
}

export interface FundSummary {
  openingPaise: number;
  openingDate: string | null;
  fromSubscribersPaise: number;
  fromOutsideTeamsPaise: number;
  fromUnsubscribedPlayersPaise: number;
  groundPaise: number;
  ballsPaise: number;
  balancePaise: number;
  toCollectPaise: number;
}

export async function fundSummary(db: D1Database): Promise<FundSummary> {
  const opening = Number((await getSetting(db, "fund_opening_paise")) ?? 0);
  const openingDate = await getSetting(db, "fund_opening_date");
  // Money in, money out and what's still owed, in one round trip.
  const [received, spent, outstandingRows] = (await readMany(db, [
    stmt(
      db,
      `SELECT payer_type, SUM(amount_paise) AS total FROM payments
        WHERE voided_at IS NULL AND status = 'confirmed' GROUP BY payer_type`,
    ),
    stmt(db, "SELECT category, SUM(amount_paise) AS total FROM expenses WHERE voided_at IS NULL GROUP BY category"),
    stmt(
      db,
      `SELECT COALESCE(SUM(balance), 0) AS total FROM (
         SELECT payer_type, payer_id, SUM(owed_paise) - SUM(paid_paise) AS balance
           FROM v_ledger GROUP BY payer_type, payer_id) WHERE balance > 0`,
    ),
  ])) as [{ payer_type: PayerType; total: number }[], { category: "ground" | "balls"; total: number }[], { total: number }[]];
  const outstanding = outstandingRows[0];
  const r = (t: PayerType) => received.find((x) => x.payer_type === t)?.total ?? 0;
  const s = (cat: "ground" | "balls") => spent.find((x) => x.category === cat)?.total ?? 0;
  const fromSubscribersPaise = r("subscriber");
  const fromOutsideTeamsPaise = r("outside_team");
  const fromUnsubscribedPlayersPaise = r("unsubscribed_player");
  const groundPaise = s("ground");
  const ballsPaise = s("balls");
  return {
    openingPaise: opening,
    openingDate,
    fromSubscribersPaise,
    fromOutsideTeamsPaise,
    fromUnsubscribedPlayersPaise,
    groundPaise,
    ballsPaise,
    balancePaise:
      opening + fromSubscribersPaise + fromOutsideTeamsPaise + fromUnsubscribedPlayersPaise - groundPaise - ballsPaise,
    toCollectPaise: outstanding?.total ?? 0,
  };
}
