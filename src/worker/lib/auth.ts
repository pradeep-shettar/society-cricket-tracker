import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv, Role, SessionUser, UserStatus } from "../env";
import { all, allSettings, first, nowIso, stmt } from "./db";
import { ApiError } from "./errors";
import { randomToken, sha256Hex } from "./security";

const COOKIE_NAME = "session"; // sent as "__Host-session"
const SESSION_DAYS = 14;
const LOGIN_WINDOW_MINUTES = 10;
const LOGIN_MAX_ATTEMPTS = 10;

export interface UserRow {
  id: string;
  email: string;
  google_sub: string | null;
  google_name: string | null;
  subscriber_id: string | null;
  role: "admin" | "viewer";
  status: UserStatus;
  version: number;
}

export function ownerEmail(c: Context<AppEnv>): string {
  return (c.env.OWNER_EMAIL ?? "").trim().toLowerCase();
}

export function effectiveRole(row: Pick<UserRow, "email" | "role">, owner: string): Role {
  if (owner && row.email === owner) return "owner";
  return row.role;
}

export function toSessionUser(row: UserRow, owner: string): SessionUser {
  return {
    id: row.id,
    email: row.email,
    googleName: row.google_name,
    role: effectiveRole(row, owner),
    status: row.status,
    subscriberId: row.subscriber_id,
  };
}

export async function createSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await c.env.DB.batch([
    stmt(c.env.DB, "DELETE FROM sessions WHERE user_id = ? AND expires_at < ?", userId, now.toISOString()),
    stmt(
      c.env.DB,
      "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      tokenHash,
      userId,
      now.toISOString(),
      expires.toISOString(),
    ),
  ]);
  setCookie(c, COOKIE_NAME, token, {
    prefix: "host",
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Strict",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export async function endSession(c: Context<AppEnv>) {
  const token = getCookie(c, COOKIE_NAME, "host");
  if (token) {
    await stmt(c.env.DB, "DELETE FROM sessions WHERE token_hash = ?", await sha256Hex(token)).run();
  }
  deleteCookie(c, COOKIE_NAME, { prefix: "host", path: "/", secure: true });
}

export function endAllSessionsStatement(db: D1Database, userId: string) {
  return stmt(db, "DELETE FROM sessions WHERE user_id = ?", userId);
}

/** Reads the session cookie; the user's role and status come fresh from the database every time. */
export const loadUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("user", null);
  const token = getCookie(c, COOKIE_NAME, "host");
  // Look up the session and the club's settings side by side: one round trip of waiting, not two.
  const settings = allSettings(c.env.DB);
  if (token && token.length < 100) {
    const [row] = await Promise.all([
      first<UserRow>(
        c.env.DB,
        `SELECT u.id, u.email, u.google_sub, u.google_name, u.subscriber_id, u.role, u.status, u.version
           FROM sessions s JOIN app_users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
        await sha256Hex(token),
        nowIso(),
      ),
      settings,
    ]);
    if (row && row.status !== "inactive") c.set("user", toSessionUser(row, ownerEmail(c)));
  } else {
    await settings;
  }
  return next();
};

export function currentUser(c: Context<AppEnv>): SessionUser {
  const user = c.get("user");
  if (!user) throw new ApiError(401, "signed_out", "Please sign in.");
  return user;
}

/** Signed in and approved. */
export function requireActive(c: Context<AppEnv>): SessionUser {
  const user = currentUser(c);
  if (user.status !== "active") {
    throw new ApiError(403, "not_approved", "Your login is waiting for an admin to approve it.");
  }
  return user;
}

export function requireAdmin(c: Context<AppEnv>): SessionUser {
  const user = requireActive(c);
  if (user.role !== "admin" && user.role !== "owner") throw new ApiError(403, "forbidden", "Only admins can do that.");
  return user;
}

export function requireOwner(c: Context<AppEnv>): SessionUser {
  const user = requireActive(c);
  if (user.role !== "owner") throw new ApiError(403, "forbidden", "Only the owner can do that.");
  return user;
}

export const isAdmin = (user: SessionUser | null) =>
  !!user && user.status === "active" && (user.role === "admin" || user.role === "owner");

/** At most LOGIN_MAX_ATTEMPTS sign-ins per IP per 10 minutes. */
export async function throttleLogin(c: Context<AppEnv>) {
  const windowMs = LOGIN_WINDOW_MINUTES * 60_000;
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs).toISOString();
  const row = await first<{ count: number }>(
    c.env.DB,
    `INSERT INTO login_attempts (ip_hash, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (ip_hash, window_start) DO UPDATE SET count = count + 1
     RETURNING count`,
    c.get("ipHash"),
    windowStart,
  );
  if ((row?.count ?? 0) === 1) {
    // First attempt in a new window: tidy rows older than a day.
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    await stmt(c.env.DB, "DELETE FROM login_attempts WHERE window_start < ?", dayAgo).run();
  }
  if ((row?.count ?? 0) > LOGIN_MAX_ATTEMPTS) {
    throw new ApiError(429, "too_many_attempts", "Too many sign-in attempts. Wait 10 minutes and try again.");
  }
}

export async function findUserByIdentity(db: D1Database, sub: string, email: string) {
  const rows = await all<UserRow>(
    db,
    `SELECT id, email, google_sub, google_name, subscriber_id, role, status, version
       FROM app_users WHERE google_sub = ? OR email = ? ORDER BY google_sub = ? DESC LIMIT 1`,
    sub,
    email,
    sub,
  );
  return rows[0] ?? null;
}

