import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { formatDate, formatINR, formatTime, groundShare, istToday, type PayerType } from "../../shared/domain";
import { del, errorMessage, post, useApi } from "../api";
import { PayDialog, ReasonDialog, RecordPaymentDialog } from "../components/dialogs";
import { ErrorNote, FormError, Loading, Money, Section } from "../components/ui";
import { useSession } from "../session";
import type { MatchDayDetail } from "../types";
import { MatchDayForm } from "./MatchDayForm";

interface Payer {
  type: PayerType;
  id: string;
  name: string;
  amountPaise: number;
}

export function MatchDayPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { isAdmin } = useSession();
  const { data, error, loading, reload } = useApi<MatchDayDetail>(`/api/match-days/${id}`);
  const [editing, setEditing] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [collect, setCollect] = useState<Payer | null>(null);
  const [record, setRecord] = useState<Payer | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;

  const played = data.status === "played";
  const canMarkPlayed = !played && data.slot.slotDate <= istToday();
  const charge = (type: PayerType, payerId: string) =>
    data.charges.find((c) => c.payerType === type && c.payerId === payerId)?.amountPaise ?? null;
  const share = data.teams[0]?.sharePaise ?? null;
  const fee = played ? data.matchFeePaise : data.currentMatchFeePaise;

  async function markPlayed() {
    if (!data) return;
    setBusy(true);
    setActionError(null);
    try {
      await post(`/api/match-days/${data.id}/played`, { version: data.version });
      await reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const payerActions = (p: Payer) =>
    isAdmin &&
    played && (
      <div className="flex w-full justify-end gap-1 sm:w-auto">
        <button className="btn btn-secondary btn-small" onClick={() => setCollect(p)}>
          Collect
        </button>
        <button className="btn btn-secondary btn-small" onClick={() => setRecord(p)}>
          Record
        </button>
      </div>
    );

  return (
    <div>
      <Link to="/matches" className="text-outfield underline">
        All match days
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-4xl">{formatDate(data.slot.slotDate)}</h1>
          <p className="text-muted">
            {formatTime(data.slot.startTime)}
            {data.slot.endTime ? `–${formatTime(data.slot.endTime)}` : ""}
            {data.slot.ground ? ` at ${data.slot.ground}` : ""} · ground fee {formatINR(data.slot.groundFeePaise)}
            {data.outsideQuotePaise !== null ? ` · quoted ${formatINR(data.outsideQuotePaise)} to outside teams` : ""}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${played ? "bg-paid-bg text-paid" : "bg-partial-bg text-partial"}`}>
          {played ? "Played" : "Scheduled"}
        </span>
      </div>
      {data.notes && <p className="mt-2">{data.notes}</p>}

      {isAdmin && (
        <div className="mt-4">
          <FormError message={actionError} />
          <div className="flex flex-wrap gap-2">
            {canMarkPlayed && (
              <button className="btn btn-primary" onClick={markPlayed} disabled={busy}>
                Mark played and raise charges
              </button>
            )}
            <button className="btn btn-secondary" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button className="btn btn-danger" onClick={() => setVoiding(true)}>
              Void match day
            </button>
          </div>
          {!played && !canMarkPlayed && <p className="mt-2 text-sm text-muted">You can mark it played on or after the match date.</p>}
        </div>
      )}

      <Section title="Teams">
        <ul className="panel">
          {data.teams.map((t) => {
            const owed = t.kind === "outside" ? charge("outside_team", t.id) : null;
            return (
              <li key={t.id} className="list-row flex-wrap">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{t.name}</p>
                  <p className="text-sm text-muted">
                    {t.kind === "internal" ? "Our team · share paid by the fund" : owed !== null ? `Owes ${formatINR(owed)} for the ground` : "Outside team"}
                  </p>
                </div>
                {t.sharePaise !== null && <Money paise={t.sharePaise} />}
                {t.kind === "outside" && payerActions({ type: "outside_team", id: t.id, name: t.name, amountPaise: owed ?? 0 })}
              </li>
            );
          })}
        </ul>
        {!played && share === null && data.teams.length > 0 && (
          <p className="mt-2 text-sm text-muted">
            {data.outsideQuotePaise !== null
              ? `Each outside team will owe ${formatINR(groundShare(data.outsideQuotePaise, data.teams.length))} (${formatINR(data.outsideQuotePaise)} ÷ ${data.teams.length} teams) once marked played.`
              : "No outside team plays, so there's nothing to collect for the ground from this match."}
          </p>
        )}
      </Section>

      <Section title="Unsubscribed players">
        {data.guests.length === 0 ? (
          <p className="panel px-4 py-4 text-muted">No guests in this match.</p>
        ) : (
          <ul className="panel">
            {data.guests.map((g) => (
              <li key={g.playerId} className="list-row flex-wrap">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {g.name}
                    {g.phoneLast4 ? <span className="ml-1 text-sm font-normal text-muted">…{g.phoneLast4}</span> : null}
                  </p>
                  <p className="text-sm text-muted">Played for {g.teamName}</p>
                </div>
                {fee !== null && <Money paise={g.feePaise ?? fee} />}
                {payerActions({ type: "unsubscribed_player", id: g.playerId, name: g.name, amountPaise: charge("unsubscribed_player", g.playerId) ?? 0 })}
              </li>
            ))}
          </ul>
        )}
        {!played && data.guests.length > 0 && (
          <p className="mt-2 text-sm text-muted">
            {fee !== null ? `Match fee ${formatINR(fee)} each, charged once marked played.` : "Set the match fee in Settings before marking played."}
          </p>
        )}
      </Section>

      <MatchDayForm open={editing} onClose={() => setEditing(false)} onSaved={() => void reload()} editing={data} />
      <ReasonDialog
        open={voiding}
        title="Void this match day?"
        explain="Its charges stop counting and the slot opens again. Payments already received stay recorded."
        confirmLabel="Void match day"
        onClose={() => setVoiding(false)}
        onConfirm={async (reason) => {
          await del(`/api/match-days/${data.id}`, { reason, version: data.version });
          navigate("/matches");
        }}
      />
      {collect && <PayDialog open onClose={() => setCollect(null)} payerType={collect.type} payerId={collect.id} />}
      {record && (
        <RecordPaymentDialog
          open
          onClose={() => setRecord(null)}
          onSaved={() => void reload()}
          payerType={record.type}
          payerId={record.id}
          payerName={record.name}
          suggestedPaise={record.amountPaise}
        />
      )}
    </div>
  );
}
