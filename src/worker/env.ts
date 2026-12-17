export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** Public OAuth client ID (wrangler.jsonc "vars"). */
  GOOGLE_CLIENT_ID: string;
  /** Secret: the owner's Gmail address. */
  OWNER_EMAIL: string;
  /** Secret: salt for hashing IP addresses in logs and throttles. */
  IP_HASH_SALT: string;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name?: string;
}

/** Injected so tests can replace Google's token check. */
export interface Deps {
  verifyGoogleToken(credential: string, clientId: string): Promise<GoogleIdentity>;
}

export type Role = "owner" | "admin" | "viewer";
export type UserStatus = "unlinked" | "pending" | "active" | "rejected" | "inactive";

export interface SessionUser {
  id: string;
  email: string;
  googleName: string | null;
  /** Effective role: the OWNER_EMAIL account is always "owner". */
  role: Role;
  status: UserStatus;
  subscriberId: string | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    user: SessionUser | null;
    ipHash: string;
    deps: Deps;
  };
};
