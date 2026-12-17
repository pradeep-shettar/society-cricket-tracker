import { useCallback, useEffect, useState } from "react";
import { errorMessage, get } from "../api";
import { ErrorNote, Loading } from "../components/ui";

interface Entry {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
}

const ENTITIES: Record<string, string> = {
  "": "Everything",
  subscriber: "Subscribers",
  outside_team: "Outside teams",
  unsubscribed_player: "Unsubscribed players",
  slot: "Slots",
  match_day: "Match days",
  payment: "Payments",
  charge: "Charges",
  quarter: "Quarterly dues",
  expense: "Expenses",
  app_user: "Logins and roles",
  settings: "Settings",
  fee_setting: "Fees",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

function Json({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div className="min-w-0 flex-1">
      <p className="text-sm font-semibold">{label}</p>
      <pre className="mt-1 overflow-x-auto rounded bg-pavilion p-2 text-xs leading-relaxed">{JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}

export function AuditLogPage() {
  const [entity, setEntity] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    async (before: number | null) => {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ limit: "50" });
      if (entity) params.set("entity", entity);
      if (query) params.set("search", query);
      if (before) params.set("before", String(before));
      try {
        const res = await get<{ entries: Entry[]; nextBefore: number | null }>(`/api/audit-log?${params}`);
        setEntries((old) => (before ? [...old, ...res.entries] : res.entries));
        setNext(res.nextBefore);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setLoading(false);
      }
    },
    [entity, query],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div>
      <h1 className="text-4xl">Audit log</h1>
      <p className="mt-2 text-muted">Every change made by an admin, newest first. Nobody can edit or delete these entries.</p>
      <form
        className="my-4 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(search.trim());
        }}
      >
        <select className="input w-auto" value={entity} onChange={(e) => setEntity(e.target.value)} aria-label="Show">
          {Object.entries(ENTITIES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <input className="input min-w-40 flex-1" placeholder="Search by admin email or action" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
        <button className="btn btn-secondary">Search</button>
      </form>
      {error && <ErrorNote message={error} onRetry={() => void load(null)} />}
      <ul className="panel">
        {entries.map((e) => (
          <li key={e.id} className="border-t border-line first:border-t-0">
            <details>
              <summary className="cursor-pointer px-4 py-3">
                <span className="font-semibold">{e.action.replace(/[._]/g, " ")}</span>
                <span className="block text-sm text-muted">
                  {when(e.at)} · {e.actor ?? "unknown"}
                </span>
              </summary>
              <div className="flex flex-col gap-3 px-4 pb-4 sm:flex-row">
                <Json label="Before" value={e.before} />
                <Json label="After" value={e.after} />
              </div>
            </details>
          </li>
        ))}
      </ul>
      {loading && <Loading />}
      {!loading && entries.length === 0 && !error && <p className="py-6 text-muted">No entries match.</p>}
      {next && !loading && (
        <button className="btn btn-secondary mt-4 w-full" onClick={() => void load(next)}>
          Load older entries
        </button>
      )}
    </div>
  );
}
