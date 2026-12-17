import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { formatDate, formatTime } from "../../shared/domain";
import { useApi } from "../api";
import { Empty, ErrorNote, Loading, Section } from "../components/ui";
import { useSession } from "../session";
import type { MatchDaySummary } from "../types";
import { MatchDayForm } from "./MatchDayForm";

function MatchRow({ m }: { m: MatchDaySummary }) {
  return (
    <li className="border-t border-line first:border-t-0">
      <Link to={`/matches/${m.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-pavilion">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">
            {formatDate(m.slotDate)}, {formatTime(m.startTime)}
          </p>
          <p className="truncate text-sm text-muted">
            {m.teams.map((t) => t.name).join(" vs ")}
            {m.guestCount > 0 ? ` · ${m.guestCount} guest${m.guestCount > 1 ? "s" : ""}` : ""}
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            m.status === "played" ? "bg-paid-bg text-paid" : "bg-partial-bg text-partial"
          }`}
        >
          {m.status === "played" ? "Played" : "Scheduled"}
        </span>
      </Link>
    </li>
  );
}

export function MatchesPage() {
  const { isAdmin } = useSession();
  const navigate = useNavigate();
  const { data, error, loading, reload } = useApi<{ matchDays: MatchDaySummary[] }>("/api/match-days");
  const [creating, setCreating] = useState(false);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const all = data?.matchDays ?? [];
  const scheduled = all.filter((m) => m.status === "scheduled").sort((a, b) => a.slotDate.localeCompare(b.slotDate));
  const played = all.filter((m) => m.status === "played");

  return (
    <div>
      <h1 className="mb-6 text-4xl">Match days</h1>
      <Section
        title="Scheduled"
        action={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setCreating(true)}>
              New match day
            </button>
          )
        }
      >
        {scheduled.length === 0 ? <Empty>No match days scheduled.</Empty> : <ul className="panel">{scheduled.map((m) => <MatchRow key={m.id} m={m} />)}</ul>}
      </Section>
      <Section title="Played">
        {played.length === 0 ? <Empty>No matches played yet.</Empty> : <ul className="panel">{played.map((m) => <MatchRow key={m.id} m={m} />)}</ul>}
      </Section>
      {isAdmin && <MatchDayForm open={creating} onClose={() => setCreating(false)} onSaved={(id) => navigate(`/matches/${id}`)} />}
    </div>
  );
}
