import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { createApp } from "../src/worker/app";
import type { Env } from "../src/worker/env";
import { ApiError } from "../src/worker/lib/errors";

/** Split a migration file into statements, keeping trigger bodies whole. */
export function splitSql(sql: string): string[] {
  const statements: string[] = [];
  let buffer: string[] = [];
  let inTrigger = false;
  for (const line of sql.split("\n")) {
    if (line.trim().startsWith("--") || line.trim() === "") continue;
    buffer.push(line);
    if (/^\s*CREATE\s+TRIGGER/i.test(line)) inTrigger = true;
    const trimmed = line.trim();
    const done = inTrigger ? /^END;$/i.test(trimmed) : trimmed.endsWith(";");
    if (done) {
      statements.push(buffer.join("\n").trim().replace(/;$/, ""));
      buffer = [];
      inTrigger = false;
    }
  }
  return statements;
}

export const OWNER = "owner@example.com";

export async function setupTestApp() {
  process.env.WRANGLER_SEND_METRICS = "false";
  const proxy = await getPlatformProxy<{ DB: D1Database }>({
    configPath: join(import.meta.dirname, "wrangler.test.jsonc"),
    persist: false,
  });
  const db = proxy.env.DB;
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    for (const s of splitSql(readFileSync(join(dir, file), "utf8"))) await db.prepare(s).run();
  }
  const env: Env = {
    DB: db,
    ASSETS: { fetch: async () => new Response("<html>app</html>") } as unknown as Fetcher,
    GOOGLE_CLIENT_ID: "test-client-id",
    OWNER_EMAIL: OWNER,
    IP_HASH_SALT: "test-salt",
  };
  // Fake Google: a credential "test:<email>:<name>" signs in as that account.
  const app = createApp({
    verifyGoogleToken: async (credential) => {
      if (!credential.startsWith("test:")) throw new ApiError(401, "invalid_token", "bad token");
      const [, email = "", name = ""] = credential.split(":");
      return { sub: `sub-${email}`, email: email.toLowerCase(), name };
    },
  });
  return { proxy, db, env, app };
}

export type TestCtx = Awaited<ReturnType<typeof setupTestApp>>;

export interface Res<T = any> {
  status: number;
  body: T;
}

/** A browser session: keeps its cookie and sends same-origin JSON requests. */
export class Client {
  cookie = "";
  constructor(private ctx: TestCtx, private ip = "10.0.0.1") {}

  async req<T = any>(method: string, path: string, data?: unknown, extraHeaders: Record<string, string> = {}): Promise<Res<T>> {
    const headers: Record<string, string> = { origin: "http://localhost", "cf-connecting-ip": this.ip, ...extraHeaders };
    if (this.cookie) headers.cookie = this.cookie;
    const init: RequestInit = { method, headers };
    if (method !== "GET") {
      headers["content-type"] ??= "application/json";
      init.body = JSON.stringify(data ?? {});
    }
    const res = await this.ctx.app.request(path, init, this.ctx.env);
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const m = setCookie.match(/__Host-session=([^;]*)/);
      if (m) this.cookie = m[1] ? `__Host-session=${m[1]}` : "";
    }
    const text = await res.text();
    let body: any = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, body };
  }

  get = <T = any>(path: string) => this.req<T>("GET", path);
  post = <T = any>(path: string, data?: unknown) => this.req<T>("POST", path, data);
  put = <T = any>(path: string, data?: unknown) => this.req<T>("PUT", path, data);
  del = <T = any>(path: string, data?: unknown) => this.req<T>("DELETE", path, data);

  signIn(email: string, name = "Test Person", joinCode?: string) {
    return this.post("/api/auth/google", { credential: `test:${email}:${name}`, joinCode });
  }
}
