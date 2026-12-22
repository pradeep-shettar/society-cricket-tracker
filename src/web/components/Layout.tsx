import { useEffect, type ReactNode } from "react";
import { NavLink } from "react-router";
import { prefetch } from "../api";
import { useSession } from "../session";
import { NAV } from "../tabs";


export function Layout({ children }: { children: ReactNode }) {
  const { config, user } = useSession();
  const active = user?.status === "active";

  // Once the first page is up, quietly load the other tabs so switching is instant.
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => {
      for (const n of NAV) if (n.data) prefetch(n.data);
    }, 1500);
    return () => clearTimeout(timer);
  }, [active]);
  const warm = (path: string | null) => () => {
    if (active && path) prefetch(path);
  };
  const navClass = ({ isActive }: { isActive: boolean }) =>
    `flex-auto md:flex-none px-1 md:px-3 py-2 text-center font-display text-base md:text-lg font-semibold tracking-wide rounded-md ${
      isActive ? "bg-white/15 text-white" : "text-white/75 hover:text-white"
    }`;
  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:bg-white focus:p-2">
        Skip to content
      </a>
      <header className="bg-board text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate font-display text-2xl font-semibold leading-tight">{config?.clubName ?? "Society Cricket"}</p>
          </div>
          <nav aria-label="Main" className="hidden gap-1 md:flex">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={navClass} onPointerEnter={warm(n.data)} onFocus={warm(n.data)}>
                {n.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-4 pb-28 pt-6 md:pb-12">
        {children}
      </main>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-20 flex gap-0.5 bg-board px-1.5 pt-1.5 md:hidden"
        style={{ paddingBottom: "max(0.375rem, env(safe-area-inset-bottom))" }}
      >
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} className={navClass} onPointerDown={warm(n.data)}>
            {n.label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
