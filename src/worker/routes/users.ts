import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { effectiveRole, endAllSessionsStatement, ownerEmail, requireOwner } from "../lib/auth";
import { all, audit, first, guardVersion, nowIso, runBatch, stmt } from "../lib/db";
import { conflict, forbidden, notFound } from "../lib/errors";
import { body, zVersion } from "../lib/validate";

const r = new Hono<AppEnv>();

interface UserListRow {
  id: string;
  email: string;
  google_name: string | null;
  role: "admin" | "viewer";
  status: string;
  subscriber_id: string | null;
  subscriber_name: string | null;
  created_at: string;
  version: number;
}

/** Owner only: every login with its role and status. */
r.get("/users", async (c) => {
  requireOwner(c);
  const owner = ownerEmail(c);
  const rows = await all<UserListRow>(
    c.env.DB,
    `SELECT u.id, u.email, u.google_name, u.role, u.status, u.subscriber_id, s.name AS subscriber_name,
            u.created_at, u.version
       FROM app_users u LEFT JOIN subscribers s ON s.id = u.subscriber_id
      ORDER BY u.status = 'active' DESC, COALESCE(s.name, u.google_name, u.email)`,
  );
  return c.json({
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      googleName: u.google_name,
      role: effectiveRole(u, owner),
      status: u.status,
      subscriberId: u.subscriber_id,
      subscriberName: u.subscriber_name,
      createdAt: u.created_at,
      version: u.version,
    })),
  });
});

async function loadTarget(c: Parameters<typeof requireOwner>[0], id: string) {
  const target = await first<UserListRow>(
    c.env.DB,
    "SELECT id, email, role, status, subscriber_id, version FROM app_users WHERE id = ?",
    id,
  );
  if (!target) throw notFound("Login");
  if (target.email === ownerEmail(c)) throw forbidden("The owner's own role can't be changed here.");
  return target;
}

r.put("/users/:id/role", async (c) => {
  requireOwner(c);
  const id = c.req.param("id");
  const input = await body(c, z.object({ role: z.enum(["admin", "viewer"]), version: zVersion }));
  const target = await loadTarget(c, id);
  if (target.status !== "active") throw conflict("not_active", "Only an approved login can be made an admin.");
  if (target.role === input.role) return c.json({ ok: true });
  const db = c.env.DB;
  await runBatch(db, [
    guardVersion(db, "app_users", id, input.version),
    stmt(db, "UPDATE app_users SET role = ?, updated_at = ?, version = version + 1 WHERE id = ?", input.role, nowIso(), id),
    audit(c, {
      action: input.role === "admin" ? "user.grant_admin" : "user.revoke_admin",
      entity: "app_user",
      entityId: id,
      before: { role: target.role },
      after: { role: input.role, email: target.email },
    }),
  ]);
  return c.json({ ok: true });
});

r.put("/users/:id/status", async (c) => {
  requireOwner(c);
  const id = c.req.param("id");
  const input = await body(c, z.object({ status: z.enum(["active", "inactive"]), version: zVersion }));
  const target = await loadTarget(c, id);
  const db = c.env.DB;
  const now = nowIso();
  if (input.status === "inactive") {
    if (target.status === "inactive") return c.json({ ok: true });
    await runBatch(db, [
      guardVersion(db, "app_users", id, input.version),
      stmt(
        db,
        "UPDATE app_users SET status = 'inactive', role = 'viewer', updated_at = ?, version = version + 1 WHERE id = ?",
        now,
        id,
      ),
      endAllSessionsStatement(db, id),
      audit(c, {
        action: "user.deactivate",
        entity: "app_user",
        entityId: id,
        before: { status: target.status, role: target.role },
        after: { status: "inactive", email: target.email },
      }),
    ]);
    return c.json({ ok: true });
  }
  if (target.status !== "inactive") return c.json({ ok: true });
  // Reactivating: back to approved if still linked to a name, else they pick a name again.
  const next = target.subscriber_id ? "active" : "unlinked";
  await runBatch(db, [
    guardVersion(db, "app_users", id, input.version),
    stmt(db, "UPDATE app_users SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?", next, now, id),
    audit(c, {
      action: "user.reactivate",
      entity: "app_user",
      entityId: id,
      before: { status: "inactive" },
      after: { status: next, email: target.email },
    }),
  ]);
  return c.json({ ok: true });
});

export default r;
