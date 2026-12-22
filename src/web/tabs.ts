/** The main tabs, and the API data each one shows (so it can be loaded ahead of time). */
export const NAV = [
  { to: "/", label: "Home", end: true, data: "/api/dashboard" },
  { to: "/matches", label: "Matches", end: false, data: "/api/match-days" },
  { to: "/people", label: "People", end: false, data: "/api/subscribers" },
  { to: "/slots", label: "Slots", end: false, data: "/api/slots" },
  { to: "/guide", label: "Guide", end: false, data: null },
  { to: "/more", label: "More", end: false, data: null },
] as const;
