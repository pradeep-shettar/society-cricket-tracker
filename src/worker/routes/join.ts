import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { currentUser, endAllSessionsStatement, requireAdmin } from "../lib/auth";
import { all, audit, first, guardVersion, nowIso, runBatch, stmt } from "../lib/db";
import { ApiError, conflict, notFound } from "../lib/errors";
import { body, zId, zVersion } from "../lib/validate";

const r = new Hono<AppEnv>();

const UNCLAIMED_SQL = `
  SELECT s.id, s.name FROM subscribers s
   WHERE s.voided_at IS NULL AND s.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM app_users u WHERE u.subscriber_id = s.id AND u.status = 'active')`;

/** Names a new member can pick: subscribers with no approved login yet. */
r.get("/join/names", async (c) => {
  currentUser(c);
  const names = await all<{ id: string; name: string }>(c.env.DB, `${UNCLAIMED_SQL} ORDER BY s.name`);
  return c.json({ names });
});

/**
 * An admin or the owner un-links their own login from a name, e.g. after
 * picking the wrong one. Other members ask an admin, since an admin approved theirs.
 */
r.delete("/join", async (c) => {
  const user = currentUser(c);
  if (user.status !== "active" || user.role === "viewer") {
    throw new ApiError(403, "forbidden", "Ask an admin to change which name is yours.");
  }
  if (!user.subscriberId) return c.json({ ok: true });
  await runBatch(c.env.DB, [
    stmt(
      c.env.DB,
      "UPDATE app_users SET subscriber_id = NULL, updated_at = ?, version = version + 1 WHERE id = ?",
      nowIso(),
      user.id,
    ),
    audit(c, { action: "user.unlink_self", entity: "app_user", entityId: user.id, before: { subscriberId: user.subscriberId } }),
  ]);
  return c.json({ ok: true });
});

/** "This is me": a new login claims a subscriber name and waits for approval. */
r.post("/join", async (c) => {
  const user = currentUser(c);
  const { subscriberId } = await body(c, z.object({ subscriberId: zId }));
  const db = c.env.DB;
  const unclaimed = await first<{ id: string; name: string }>(db, `${UNCLAIMED_SQL} AND s.id = ?`, subscriberId);
  if (!unclaimed) throw conflict("not_available", "That name is not available. Pick another or ask an admin.");
  const now = nowIso();

  if (user.status === "active") {
    // Admins and the owner can link themselves straight away.
    if (user.role === "viewer") throw conflict("already_linked", "Your login is already linked to a name.");
    if (user.subscriberId) throw conflict("already_linked", "Your login is already linked to a name.");
    await runBatch(db, [
      stmt(
        db,
        "UPDATE app_users SET subscriber_id = ?, updated_at = ?, version = version + 1 WHERE id = ?",
        subscriberId,
        now,
        user.id,
      ),
      audit(c, { action: "user.link_self", entity: "app_user", entityId: user.id, after: { subscriberId } }),
    ]);
    return c.json({ status: "active" });
  }

  if (!["unlinked", "pending", "rejected"].includes(user.status)) {
    throw new ApiError(403, "forbidden", "You can't change your name link.");
  }
  await runBatch(db, [
    stmt(
      db,
      `UPDATE app_users SET subscriber_id = ?, status = 'pending', requested_at = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      subscriberId,
      now,
      now,
      user.id,
    ),
    audit(c, {
      action: "user.join_request",
      entity: "app_user",
      entityId: user.id,
      after: { subscriberId, subscriberName: unclaimed.name },
    }),
  ]);
  return c.json({ status: "pending" });
});

r.get("/join-requests", async (c) => {
  requireAdmin(c);
  const requests = await all(
    c.env.DB,
    `SELECT u.id, u.email, u.google_name AS googleName, u.requested_at AS requestedAt, u.version,
            s.id AS subscriberId, s.name AS subscriberName
       FROM app_users u JOIN subscribers s ON s.id = u.subscriber_id
      WHERE u.status = 'pending'
      ORDER BY u.requested_at`,
  );
  return c.json({ requests });
});

r.post("/join-requests/:id/approve", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const { version } = await body(c, z.object({ version: zVersion }));
  const db = c.env.DB;
  const target = await first<{ id: string; status: string; subscriber_id: string; email: string }>(
    db,
    "SELECT id, status, subscriber_id, email FROM app_users WHERE id = ?",
    id,
  );
  if (!target) throw notFound("Join request");
  if (target.status !== "pending") throw conflict("not_pending", "This request has already been handled.");
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "app_users", id, version),
    stmt(
      db,
      `UPDATE app_users SET status = 'active', role = 'viewer', decided_at = ?, decided_by = ?, updated_at = ?,
              version = version + 1 WHERE id = ?`,
      now,
      c.get("user")?.email ?? null,
      now,
      id,
    ),
    audit(c, {
      action: "user.approve",
      entity: "app_user",
      entityId: id,
      before: { status: "pending" },
      after: { status: "active", subscriberId: target.subscriber_id, email: target.email },
    }),
  ]);
  return c.json({ ok: true });
});

r.post("/join-requests/:id/reject", async (c) => {
  requireAdmin(c);
  const id = c.req.param("id");
  const { version, reason } = await body(
    c,
    z.object({ version: zVersion, reason: z.string().trim().max(200).optional() }),
  );
  const db = c.env.DB;
  const target = await first<{ status: string; subscriber_id: string }>(
    db,
    "SELECT status, subscriber_id FROM app_users WHERE id = ?",
    id,
  );
  if (!target) throw notFound("Join request");
  if (target.status !== "pending") throw conflict("not_pending", "This request has already been handled.");
  const now = nowIso();
  await runBatch(db, [
    guardVersion(db, "app_users", id, version),
    stmt(
      db,
      `UPDATE app_users SET status = 'rejected', subscriber_id = NULL, decided_at = ?, decided_by = ?,
              updated_at = ?, version = version + 1 WHERE id = ?`,
      now,
      c.get("user")?.email ?? null,
      now,
      id,
    ),
    endAllSessionsStatement(db, id),
    audit(c, {
      action: "user.reject",
      entity: "app_user",
      entityId: id,
      before: { status: "pending", subscriberId: target.subscriber_id },
      after: { status: "rejected", reason: reason ?? null },
    }),
  ]);
  return c.json({ ok: true });
});

export default r;
