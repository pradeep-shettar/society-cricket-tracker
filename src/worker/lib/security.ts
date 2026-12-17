import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { ApiError } from "./errors";

/** Headers on every API response (static files get theirs from public/_headers). */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("Cache-Control", "no-store");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("X-Frame-Options", "DENY");
  h.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  h.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  h.set("X-Robots-Tag", "noindex, nofollow");
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Blocks forged cross-site writes: every write must come from this site's own
 * pages (Origin header) and carry a JSON body. Works with SameSite=Strict cookies.
 */
export const sameOriginWrites: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (SAFE_METHODS.has(c.req.method)) return next();
  const origin = c.req.header("origin");
  const expected = new URL(c.req.url).origin;
  if (!origin || origin !== expected) {
    throw new ApiError(403, "bad_origin", "Request blocked: it did not come from this site.");
  }
  const contentType = c.req.header("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new ApiError(415, "json_only", "Send the request as JSON.");
  }
  return next();
};

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hashed client IP: enough to throttle and to correlate audit rows, never the raw address. */
export const ipHasher: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const hash = await sha256Hex(`${c.env.IP_HASH_SALT ?? ""}|${ip}`);
  c.set("ipHash", hash.slice(0, 32));
  return next();
};

/** Constant-time comparison for short secrets such as the join code. */
export function safeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) {
    diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  }
  return diff === 0;
}

export function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const b of raw) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Human-friendly code for join links: no look-alike characters. */
export function randomJoinCode(length = 10): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const raw = crypto.getRandomValues(new Uint8Array(length));
  return [...raw].map((b) => alphabet[b % alphabet.length]).join("");
}
