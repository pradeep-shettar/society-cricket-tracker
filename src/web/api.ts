import { useCallback, useEffect, useRef, useState } from "react";

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details: unknown = null,
  ) {
    super(message);
  }
}

// On a patchy connection a request can stall and never answer. Reads give up
// after a while and try once more (a fresh attempt usually gets through);
// writes are never repeated automatically, so a change can't be applied twice.
const READ_TIMEOUT_MS = 8_000;
const READ_RETRY_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

async function fetchWithin(path: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(path, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Same-origin JSON request. The session cookie travels automatically. */
export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: {} };
  if (method !== "GET") {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify(body ?? {});
  }
  let res: Response;
  try {
    if (method === "GET") {
      try {
        res = await fetchWithin(path, init, READ_TIMEOUT_MS);
      } catch {
        res = await fetchWithin(path, init, READ_RETRY_TIMEOUT_MS);
      }
    } else {
      res = await fetchWithin(path, init, WRITE_TIMEOUT_MS);
    }
  } catch {
    throw new ApiFailure(
      0,
      "offline",
      method === "GET"
        ? "Couldn't reach the server. Check your connection and try again."
        : "No answer from the server. Check your connection, then check whether the change was saved before trying again.",
    );
  } finally {
    // Any write (or sign-in/out) may change what every page shows, so forget
    // what we've seen and let pages fetch afresh.
    if (method !== "GET") forgetCachedPages();
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { code?: string; message?: string; details?: unknown };
    throw new ApiFailure(res.status, d.code ?? "error", d.message ?? `Request failed (${res.status}).`, d.details ?? null);
  }
  return data as T;
}

export const get = <T>(path: string) => api<T>("GET", path);
export const post = <T = { ok: true }>(path: string, body?: unknown) => api<T>("POST", path, body);
export const put = <T = { ok: true }>(path: string, body?: unknown) => api<T>("PUT", path, body);
export const del = <T = { ok: true }>(path: string, body?: unknown) => api<T>("DELETE", path, body);

export function errorMessage(e: unknown): string {
  if (e instanceof ApiFailure) return e.message;
  if (e instanceof Error) return e.message;
  return "Something went wrong.";
}

/** Load JSON for a screen, with a reload() for after edits. */
// ---------------------------------------------------------------------------
// Page data, kept in memory while the app is open
// ---------------------------------------------------------------------------
// Going back to a page shows what it showed last time straight away, then
// refreshes it in the background. Nothing is stored on the device: a reload
// starts empty, and any write empties it.

const pageCache = new Map<string, unknown>();
const inFlight = new Map<string, Promise<unknown>>();
let generation = 0;

function forgetCachedPages() {
  generation++;
  pageCache.clear();
  inFlight.clear();
}

function fetchPage<T>(path: string): Promise<T> {
  const pending = inFlight.get(path);
  if (pending) return pending as Promise<T>;
  const started = generation;
  const request = get<T>(path)
    .then((data) => {
      // A write since this request began means the answer may be out of date: don't keep it.
      if (started === generation) pageCache.set(path, data);
      return data;
    })
    .finally(() => {
      if (inFlight.get(path) === request) inFlight.delete(path);
    });
  inFlight.set(path, request);
  return request;
}

/** Fetch a page's data in the background so opening it feels instant. */
export function prefetch(path: string) {
  if (pageCache.has(path) || inFlight.has(path)) return;
  fetchPage(path).catch(() => {});
}

export function useApi<T>(path: string | null) {
  const cached = () => (path && pageCache.has(path) ? (pageCache.get(path) as T) : null);
  const [data, setData] = useState<T | null>(cached);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path && !pageCache.has(path));
  const seq = useRef(0);
  const shownPath = useRef(path);

  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    if (shownPath.current !== path) {
      // A different page (or record): show its last-known data, not the previous one's.
      shownPath.current = path;
      setData(cached());
      setError(null);
    }
    setLoading(true);
    try {
      const result = await fetchPage<T>(path);
      if (mine === seq.current) {
        setData(result);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(errorMessage(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, error, loading, reload: load };
}
