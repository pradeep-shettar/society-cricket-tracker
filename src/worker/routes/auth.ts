import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, SessionUser } from "../env";
import {
  createSession,
  currentUser,
  endSession,
  findUserByIdentity,
  ownerEmail,
  throttleLogin,
  toSessionUser,
} from "../lib/auth";
import { auditStatement, first, getSetting, newId, nowIso, runBatch, stmt } from "../lib/db";
import { ApiError } from "../lib/errors";
import { safeEqual } from "../lib/security";
import { body } from "../lib/validate";

const r = new Hono<AppEnv>();

export async function publicUser(db: D1Database, user: SessionUser) {
  const subscriber = user.subscriberId
    ? await first<{ name: string }>(db, "SELECT name FROM subscribers WHERE id = ?", user.subscriberId)
    : null;
  return {
    id: user.id,
    email: user.email,
    name: user.googleName,
    role: user.role,
    status: user.status,
    subscriberId: user.subscriberId,
    subscriberName: subscriber?.name ?? null,
  };
}

/** Public: what the sign-in page needs. */
r.get("/config", async (c) => {
  return c.json({
    googleClientId: c.env.GOOGLE_CLIENT_ID,
    clubName: (await getSetting(c.env.DB, "club_name")) ?? "Society Cricket",
  });
});

r.post("/auth/google", async (c) => {
  const input = await body(
    c,
    z.object({
      credential: z.string().min(20).max(4096),
      joinCode: z.string().trim().max(64).optional().nullable(),
    }),
  );
  await throttleLogin(c);
  const identity = await c.get("deps").verifyGoogleToken(input.credential, c.env.GOOGLE_CLIENT_ID);
  const db = c.env.DB;
  const owner = ownerEmail(c);
  const isOwner = owner !== "" && identity.email === owner;
  const ipHash = c.get("ipHash");
  const now = nowIso();
  const joinCode = await getSetting(db, "join_code");
  const codeOk = !!joinCode && !!input.joinCode && safeEqual(input.joinCode, joinCode);

  let user = await findUserByIdentity(db, identity.sub, identity.email);

  if (!user) {
    if (!isOwner && !codeOk) {
      throw new ApiError(
        403,
        "not_registered",
        "This Google account isn't registered yet. Ask an admin for the club's join link.",
      );
    }
    const id = newId();
    const status = isOwner ? "active" : "unlinked";
    await runBatch(db, [
      stmt(
        db,
        `INSERT INTO app_users (id, email, google_sub, google_name, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        identity.email,
        identity.sub,
        identity.name ?? null,
        isOwner ? "admin" : "viewer",
        status,
        now,
        now,
      ),
      auditStatement(db, { id, email: identity.email }, ipHash, {
        action: isOwner ? "user.owner_first_sign_in" : "user.sign_up",
        entity: "app_user",
        entityId: id,
        after: { email: identity.email, status },
      }),
    ]);
    user = await findUserByIdentity(db, identity.sub, identity.email);
    if (!user) throw new ApiError(500, "internal", "Could not create the login.");
  } else {
    if (user.google_sub && user.google_sub !== identity.sub) {
      // Same email, different Google account: refuse rather than merge.
      throw new ApiError(403, "account_mismatch", "This email is linked to a different Google account.");
    }
    if (user.status === "inactive" && !isOwner) {
      throw new ApiError(403, "inactive", "This login has been deactivated. Ask the owner if this is a mistake.");
    }
    let status = user.status;
    if (isOwner && status !== "active") status = "active";
    if (status === "rejected" && codeOk) status = "unlinked";
    await stmt(
      db,
      `UPDATE app_users SET email = ?, google_sub = ?, google_name = ?, status = ?, updated_at = ? WHERE id = ?`,
      identity.email,
      identity.sub,
      identity.name ?? user.google_name,
      status,
      now,
      user.id,
    ).run();
    user = { ...user, email: identity.email, google_sub: identity.sub, google_name: identity.name ?? user.google_name, status };
  }

  await createSession(c, user.id);
  return c.json({ user: await publicUser(db, toSessionUser(user, owner)) });
});

r.post("/auth/logout", async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

r.get("/me", async (c) => {
  const user = currentUser(c);
  return c.json({ user: await publicUser(c.env.DB, user) });
});

export default r;
