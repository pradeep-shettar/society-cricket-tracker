import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiFailure, get, post, prefetch } from "./api";
import { NAV } from "./tabs";
import type { Me } from "./types";

interface Config {
  googleClientId: string;
  clubName: string;
}

interface SessionValue {
  config: Config | null;
  user: Me | null;
  loading: boolean;
  isAdmin: boolean;
  isOwner: boolean;
  refresh: () => Promise<void>;
  setUser: (user: Me | null) => void;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await get<{ user: Me }>("/api/me");
      setUser(res.user);
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) setUser(null);
      else throw e;
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        // Ask for everything at once rather than one after the other, including
        // the opening page's data (ignored if it turns out nobody is signed in).
        const opening = NAV.find((n) => n.to === window.location.pathname)?.data;
        if (opening) prefetch(opening);
        const [cfg] = await Promise.all([get<Config>("/api/config"), refresh()]);
        setConfig(cfg);
      } catch {
        setUser(null);
      } finally {
        setLoading(false);
      }
    })();
  }, [refresh]);

  useEffect(() => {
    if (config) document.title = config.clubName;
  }, [config]);

  const signOut = useCallback(async () => {
    try {
      await post("/api/auth/logout", {});
    } finally {
      setUser(null);
    }
  }, []);

  const active = user?.status === "active";
  const value: SessionValue = {
    config,
    user,
    loading,
    isAdmin: active && (user?.role === "admin" || user?.role === "owner"),
    isOwner: active && user?.role === "owner",
    refresh,
    setUser,
    signOut,
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession outside SessionProvider");
  return value;
}
