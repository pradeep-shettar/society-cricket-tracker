import { Hono } from "hono";
import { z } from "zod";
import {
  buildUpiUri,
  istToday,
  quarterOf,
  quarterStart,
  type PayerType,
} from "../../shared/domain";
import type { AppEnv } from "../env";
import { isAdmin, requireActive, requireAdmin } from "../lib/auth";
import { all, audit, first, getQuarterShift, getSetting, getSubscriptionMode, guardVersion, newId, nowIso, runBatch, stmt } from "../lib/db";
import { badRequest, conflict, forbidden, notFound } from "../lib/errors";
import {
  body,
  zDate,
  zId,
  zOptionalText,
  zPayerType,
  zPositivePaise,
  zPaise,
  zQuarter,
  zReason,
  zUpiRef,
  zVersion,
} from "../lib/validate";
import { currentQuarter, raiseQuarterDues, refreshSharesAfter, syncQuarterShares } from "../services/dues";
import { balanceOf, balancesFor, payerName } from "../services/ledger";

const r = new Hono<AppEnv>();

async function requirePayer(db: D1Database, payerType: PayerType, payerId: string) {
  const name = await payerName(db, payerType, payerId);
  if (!name) throw notFound("Payer");
  return name;
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

const paymentInput = z.object({
  payerType: zPayerType,
  payerId: zId,
  amountPaise: zPositivePaise,
  paidOn: zDate,
  mode: z.enum(["upi", "cash", "bank"]),
  upiRef: zOptionalText(20),
  note: zOptionalText(200),
});

function checkUpiRef(ref: string | null) {
  if (ref && !/^\d{12}$/.test(ref)) throw badRequest("upiRef: must be the 12-digit UPI reference");
}

/** Claims waiting for an admin, or recent payments. */
r.get("/payments", async (c) => {
  const user = requireActive(c);
  const status = c.req.query("status");
  if (status === "claimed" && !isAdmin(user)) throw forbidden();
  const rows = await all(
    c.env.DB,
    `SELECT p.id, p.payer_type AS payerType, p.payer_id AS payerId, p.amount_paise AS amountPaise, p.paid_on AS paidOn,
            p.mode, p.upi_ref AS upiRef, p.note, p.status, p.version, p.created_at AS createdAt,
            COALESCE(s.name, ot.name, up.name) AS payerName
       FROM payments p
       LEFT JOIN subscribers s ON p.payer_type = 'subscriber' AND s.id = p.payer_id
       LEFT JOIN outside_teams ot ON p.payer_type = 'outside_team' AND ot.id = p.payer_id
       LEFT JOIN unsubscribed_players up ON p.payer_type = 'unsubscribed_player' AND up.id = p.payer_id
      WHERE p.voided_at IS NULL ${status === "claimed" ? "AND p.status = 'claimed'" : "AND p.status = 'confirmed'"}
      ORDER BY p.paid_on DESC, p.created_at DESC
      LIMIT 200`,
  );
  return c.json({ payments: rows });
});

r.post("/payments", async (c) => {
  const user = requireAdmin(c);
  const input = await body(c, paymentInput);
  checkUpiRef(input.upiRef);
  const db = c.env.DB;
  await requirePayer(db, input.payerType, input.payerId);
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO payments (id, payer_type, payer_id, amount_paise, paid_on, mode, upi_ref, note, status, recorded_by,
                             decided_by, decided_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?, ?, ?)`,
      id,
      input.payerType,
      input.payerId,
      input.amountPaise,
      input.paidOn,
      input.mode,
      input.upiRef,
      input.note,
      user.email,
      user.email,
      now,
      now,
      now,
    ),
    audit(c, { action: "payment.record", entity: "payment", entityId: id, after: input }),
  ]);
  return c.json({ id }, 201);
});

r.put("/payments/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(
    c,
    z.object({
      amountPaise: zPositivePaise,
      paidOn: zDate,
      mode: z.enum(["upi", "cash", "bank"]),
      upiRef: zOptionalText(20),
      note: zOptionalText(200),
      version: zVersion,
    }),
  );
  checkUpiRef(input.upiRef);
  const db = c.env.DB;
  const before = await first<Record<string, unknown>>(
    db,
    "SELECT amount_paise, paid_on, mode, upi_ref, note, status FROM payments WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Payment");
  await runBatch(db, [
    guardVersion(db, "payments", id, input.version),
    stmt(
      db,
      `UPDATE payments SET amount_paise = ?, paid_on = ?, mode = ?, upi_ref = ?, note = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      input.amountPaise,
      input.paidOn,
      input.mode,
      input.upiRef,
      input.note,
      nowIso(),
      id,
    ),
    audit(c, { action: "payment.update", entity: "payment", entityId: id, before, after: input }),
  ]);
  return c.json({ ok: true });
});

r.delete("/payments/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await first<Record<string, unknown>>(
    db,
    "SELECT payer_type, payer_id, amount_paise, paid_on, status FROM payments WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Payment");
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE payments SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "payment.void", entity: "payment", entityId: id, before, after: { reason } }),
  ]);
  return c.json({ ok: true });
});

/** A member says "I've paid" with the UPI reference; it counts once an admin confirms it. */
r.post("/payments/claim", async (c) => {
  const user = requireActive(c);
  if (!user.subscriberId) throw forbidden("Only a member linked to a name can report a payment.");
  const input = await body(
    c,
    z.object({ amountPaise: zPositivePaise, upiRef: zUpiRef, paidOn: zDate.optional() }),
  );
  const db = c.env.DB;
  const open = await first<{ n: number }>(
    db,
    `SELECT COUNT(*) AS n FROM payments
      WHERE payer_type = 'subscriber' AND payer_id = ? AND status = 'claimed' AND voided_at IS NULL`,
    user.subscriberId,
  );
  if ((open?.n ?? 0) >= 5) throw conflict("too_many_claims", "You already have 5 payments waiting. Ask an admin to confirm them.");
  const paidOn = input.paidOn ?? istToday();
  if (paidOn > istToday()) throw badRequest("paidOn: can't be in the future");
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO payments (id, payer_type, payer_id, amount_paise, paid_on, mode, upi_ref, status, recorded_by,
                             created_at, updated_at)
       VALUES (?, 'subscriber', ?, ?, ?, 'upi', ?, 'claimed', ?, ?, ?)`,
      id,
      user.subscriberId,
      input.amountPaise,
      paidOn,
      input.upiRef,
      user.email,
      now,
      now,
    ),
    audit(c, {
      action: "payment.claim",
      entity: "payment",
      entityId: id,
      after: { subscriberId: user.subscriberId, amountPaise: input.amountPaise, upiRef: input.upiRef, paidOn },
    }),
  ]);
  return c.json({ id }, 201);
});

async function decideClaim(c: Parameters<typeof requireAdmin>[0], decision: "confirmed" | "rejected") {
  const user = requireAdmin(c);
  const id = c.req.param("id") ?? "";
  const input = await body(c, z.object({ version: zVersion, reason: z.string().trim().max(200).optional() }));
  if (decision === "rejected" && (!input.reason || input.reason.length < 3)) {
    throw badRequest("reason: say why the claim is rejected");
  }
  const db = c.env.DB;
  const claim = await first<{ status: string; amount_paise: number; upi_ref: string; payer_id: string }>(
    db,
    "SELECT status, amount_paise, upi_ref, payer_id FROM payments WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!claim) throw notFound("Payment claim");
  if (claim.status !== "claimed") throw conflict("not_claimed", "This claim has already been handled.");
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "payments", id, input.version),
    stmt(
      db,
      `UPDATE payments SET status = ?, decided_by = ?, decided_at = ?, note = COALESCE(?, note), updated_at = ?,
              version = version + 1 WHERE id = ?`,
      decision,
      user.email,
      now,
      decision === "rejected" ? `Rejected: ${input.reason}` : null,
      now,
      id,
    ),
    audit(c, {
      action: decision === "confirmed" ? "payment.confirm_claim" : "payment.reject_claim",
      entity: "payment",
      entityId: id,
      before: { status: "claimed", amountPaise: claim.amount_paise, upiRef: claim.upi_ref, subscriberId: claim.payer_id },
      after: { status: decision, reason: input.reason ?? null },
    }),
  ]);
  return c.json({ ok: true });
}

r.post("/payments/:id/confirm", (c) => decideClaim(c, "confirmed"));
r.post("/payments/:id/reject", (c) => decideClaim(c, "rejected"));

// ---------------------------------------------------------------------------
// Charges (manual ones: quarter fees, opening dues, adjustments)
// ---------------------------------------------------------------------------

const MANUAL_KINDS = ["quarter_fee", "opening", "adjustment"] as const;

r.post("/charges", async (c) => {
  const user = requireAdmin(c);
  const input = await body(
    c,
    z.object({
      payerType: zPayerType,
      payerId: zId,
      kind: z.enum(MANUAL_KINDS),
      quarter: zQuarter.optional().nullable(),
      amountPaise: zPaise,
      chargeDate: zDate.optional().nullable(),
      note: zOptionalText(200),
    }),
  );
  const db = c.env.DB;
  await requirePayer(db, input.payerType, input.payerId);
  let chargeDate = input.chargeDate ?? istToday();
  let quarter: string | null = null;
  if (input.kind === "quarter_fee") {
    if (input.payerType !== "subscriber") throw badRequest("Quarter fees apply to subscribers only.");
    if (!input.quarter) throw badRequest("quarter: required for a quarter fee");
    quarter = input.quarter;
    chargeDate = input.chargeDate ?? quarterStart(quarter, await getQuarterShift(db));
  }
  if (input.kind === "opening") {
    chargeDate = input.chargeDate ?? (await getSetting(db, "fund_opening_date")) ?? istToday();
  }
  if (input.kind === "adjustment" && !input.note) throw badRequest("note: say what the adjustment is for");
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date, note,
                            created_at, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.payerType,
      input.payerId,
      input.kind,
      quarter,
      input.amountPaise,
      chargeDate,
      input.note,
      now,
      user.email,
      now,
    ),
    audit(c, { action: "charge.create", entity: "charge", entityId: id, after: { ...input, quarter, chargeDate } }),
  ]);
  if (quarter) await refreshSharesAfter(c, [quarterStart(quarter, await getQuarterShift(db))]);
  return c.json({ id }, 201);
});

async function manualCharge(db: D1Database, id: string) {
  const charge = await first<{
    kind: string;
    amount_paise: number;
    note: string | null;
    payer_type: string;
    payer_id: string;
    quarter: string | null;
  }>(
    db,
    "SELECT kind, amount_paise, note, payer_type, payer_id, quarter FROM charges WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!charge) throw notFound("Charge");
  if (!(MANUAL_KINDS as readonly string[]).includes(charge.kind)) {
    throw conflict("derived_charge", "This charge comes from a match day. Edit the match day instead.");
  }
  return charge;
}

r.put("/charges/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(
    c,
    z.object({ amountPaise: zPaise, reason: z.string().trim().min(3).max(200), version: zVersion }),
  );
  const db = c.env.DB;
  const before = await manualCharge(db, id);
  if (before.kind === "quarter_fee" && (await getSubscriptionMode(db)) === "ground_share") {
    throw conflict(
      "shared_subscription",
      "Subscriptions are worked out from the quarter's slots. To let someone off this quarter, remove the charge instead.",
    );
  }
  await runBatch(db, [
    guardVersion(db, "charges", id, input.version),
    stmt(
      db,
      "UPDATE charges SET amount_paise = ?, note = ?, updated_at = ?, version = version + 1 WHERE id = ?",
      input.amountPaise,
      input.reason,
      nowIso(),
      id,
    ),
    audit(c, {
      action: "charge.adjust",
      entity: "charge",
      entityId: id,
      before: { amountPaise: before.amount_paise, note: before.note },
      after: { amountPaise: input.amountPaise, reason: input.reason },
    }),
  ]);
  return c.json({ ok: true });
});

r.delete("/charges/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await manualCharge(db, id);
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE charges SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "charge.void", entity: "charge", entityId: id, before, after: { reason } }),
  ]);
  if (before.kind === "quarter_fee" && before.quarter) {
    await refreshSharesAfter(c, [quarterStart(before.quarter, await getQuarterShift(db))]);
  }
  return c.json({ ok: true });
});

r.post("/quarters/:quarter/raise-dues", async (c) => {
  const user = requireAdmin(c);
  const quarter = zQuarter.parse(c.req.param("quarter"));
  if (quarter > (await currentQuarter(c.env.DB))) throw badRequest("Dues can't be raised for a future quarter.");
  const input = await body(c, z.object({ includeJoinedDuringQuarter: z.boolean().optional() }));
  if ((await getSubscriptionMode(c.env.DB)) === "ground_share") {
    return c.json(await syncQuarterShares(c.env.DB, quarter, { id: user.id, email: user.email }, c.get("ipHash") ?? null));
  }
  const result = await raiseQuarterDues(c.env.DB, quarter, { id: user.id, email: user.email }, c.get("ipHash"), {
    includeJoinedDuringQuarter: input.includeJoinedDuringQuarter,
    feeSetDuringQuarter: true,
  });
  if (result.skippedReason === "no_fee_set") {
    throw conflict("no_fee_set", "Set the quarterly fee in Settings first.");
  }
  return c.json(result);
});

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------

const expenseInput = z.object({
  category: z.enum(["ground", "balls"]),
  amountPaise: zPositivePaise,
  spentOn: zDate,
  slotId: zId.optional().nullable(),
  ballCount: z.number().int().min(1).max(500).optional().nullable(),
  note: zOptionalText(200),
});

async function checkExpense(db: D1Database, input: z.infer<typeof expenseInput>) {
  if (input.category === "ground") {
    if (!input.slotId) throw badRequest("slotId: pick the slot this ground payment is for");
    const slot = await first(db, "SELECT 1 FROM slots WHERE id = ? AND voided_at IS NULL", input.slotId);
    if (!slot) throw notFound("Slot");
  }
}

r.get("/expenses", async (c) => {
  requireActive(c);
  const rows = await all(
    c.env.DB,
    `SELECT e.id, e.category, e.amount_paise AS amountPaise, e.spent_on AS spentOn, e.slot_id AS slotId,
            e.ball_count AS ballCount, e.note, e.version,
            s.slot_date AS slotDate, s.status AS slotStatus, nxt.slot_date AS movedToDate
       FROM expenses e
       LEFT JOIN slots s ON s.id = e.slot_id
       LEFT JOIN slots nxt ON nxt.id = s.replaced_by_slot_id
      WHERE e.voided_at IS NULL
      ORDER BY e.spent_on DESC, e.created_at DESC`,
  );
  return c.json({ expenses: rows });
});

r.post("/expenses", async (c) => {
  const user = requireAdmin(c);
  const input = await body(c, expenseInput);
  const db = c.env.DB;
  await checkExpense(db, input);
  const id = newId();
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `INSERT INTO expenses (id, category, amount_paise, spent_on, slot_id, ball_count, note, recorded_by,
                             created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.category,
      input.amountPaise,
      input.spentOn,
      input.category === "ground" ? input.slotId : null,
      input.category === "balls" ? (input.ballCount ?? null) : null,
      input.note,
      user.email,
      now,
      now,
    ),
    audit(c, { action: "expense.create", entity: "expense", entityId: id, after: input }),
  ]);
  return c.json({ id }, 201);
});

r.put("/expenses/:id", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const input = await body(c, expenseInput.extend({ version: zVersion }));
  const db = c.env.DB;
  const before = await first<Record<string, unknown>>(
    db,
    "SELECT category, amount_paise, spent_on, slot_id, ball_count, note FROM expenses WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Expense");
  await checkExpense(db, input);
  await runBatch(db, [
    guardVersion(db, "expenses", id, input.version),
    stmt(
      db,
      `UPDATE expenses SET category = ?, amount_paise = ?, spent_on = ?, slot_id = ?, ball_count = ?, note = ?,
              updated_at = ?, version = version + 1 WHERE id = ?`,
      input.category,
      input.amountPaise,
      input.spentOn,
      input.category === "ground" ? input.slotId : null,
      input.category === "balls" ? (input.ballCount ?? null) : null,
      input.note,
      nowIso(),
      id,
    ),
    audit(c, { action: "expense.update", entity: "expense", entityId: id, before, after: input }),
  ]);
  return c.json({ ok: true });
});

r.delete("/expenses/:id", async (c) => {
  const user = requireAdmin(c);
  const id = c.req.param("id");
  const { reason } = await body(c, zReason);
  const db = c.env.DB;
  const before = await first<Record<string, unknown>>(
    db,
    "SELECT category, amount_paise, spent_on, slot_id FROM expenses WHERE id = ? AND voided_at IS NULL",
    id,
  );
  if (!before) throw notFound("Expense");
  const now = nowIso();
  await runBatch(db, [
    stmt(
      db,
      `UPDATE expenses SET voided_at = ?, voided_by = ?, void_reason = ?, updated_at = ?, version = version + 1
        WHERE id = ?`,
      now,
      user.email,
      reason,
      now,
      id,
    ),
    audit(c, { action: "expense.void", entity: "expense", entityId: id, before, after: { reason } }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// UPI QR: what to pay, to whom
// ---------------------------------------------------------------------------

r.get("/pay/:payerType/:payerId", async (c) => {
  const user = requireActive(c);
  const payerType = zPayerType.parse(c.req.param("payerType"));
  const payerId = c.req.param("payerId");
  if (!isAdmin(user) && !(payerType === "subscriber" && payerId === user.subscriberId)) {
    throw forbidden("You can only open your own payment QR.");
  }
  const db = c.env.DB;
  const name = await requirePayer(db, payerType, payerId);
  const upiId = await getSetting(db, "upi_id");
  const payeeName = await getSetting(db, "upi_payee_name");
  if (!upiId || !payeeName) {
    throw conflict("upi_not_configured", "The owner hasn't set the club's UPI ID yet.");
  }
  const balance = balanceOf(await balancesFor(db, payerType, payerId), payerId);
  const amountPaise = Math.max(balance.balancePaise, 0);
  const firstName = name.split(" ")[0] ?? name;
  const note =
    payerType === "subscriber" ? `Cricket ${await currentQuarter(db)} ${firstName}` : `Cricket match ${firstName}`;
  return c.json({
    payerName: name,
    payeeName,
    upiId,
    amountPaise,
    note,
    uri: buildUpiUri({ upiId, payeeName, amountPaise, note }),
    uriWithoutAmount: buildUpiUri({ upiId, payeeName, note }),
  });
});

export default r;
