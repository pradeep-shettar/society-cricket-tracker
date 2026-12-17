import { useEffect, useState, type ReactNode } from "react";
import { formatDate, formatINR, istToday, type PayerType } from "../../shared/domain";
import { ApiFailure, del, errorMessage, post, put, useApi } from "../api";
import { LedgerDialog, PayDialog, ReasonDialog, RecordPaymentDialog } from "../components/dialogs";
import { Actions, BalanceChip, Empty, ErrorNote, Field, FormError, Loading, Modal, Money, Section } from "../components/ui";
import { useSession } from "../session";
import type { Balance, OutsideTeam, Player, Subscriber } from "../types";

type Tab = "subscribers" | "teams" | "players";

interface Target {
  type: PayerType;
  id: string;
  name: string;
  balancePaise: number;
}

// ---------------------------------------------------------------------------
// Admin queues: join requests and "I've paid" claims
// ---------------------------------------------------------------------------

function Queues({ onChanged }: { onChanged: () => void }) {
  const joins = useApi<{
    requests: { id: string; email: string; googleName: string | null; subscriberName: string; version: number }[];
  }>("/api/join-requests");
  const claims = useApi<{
    payments: { id: string; payerName: string; amountPaise: number; paidOn: string; upiRef: string | null; version: number }[];
  }>("/api/payments?status=claimed");
  const [rejecting, setRejecting] = useState<{ kind: "join" | "claim"; id: string; version: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requests = joins.data?.requests ?? [];
  const pending = claims.data?.payments ?? [];
  if (requests.length === 0 && pending.length === 0) return null;

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await Promise.all([joins.reload(), claims.reload()]);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <div className="mb-8 rounded-xl border border-partial/40 bg-partial-bg/60 p-4">
      <h2 className="text-2xl">Waiting for you</h2>
      <FormError message={error} />
      {requests.length > 0 && (
        <>
          <h3 className="mt-3 text-xl">Join requests</h3>
          <ul className="panel mt-2">
            {requests.map((r) => (
              <li key={r.id} className="list-row flex-wrap">
                <div className="min-w-0 flex-1">
                  <p>
                    <strong>{r.googleName ?? r.email}</strong> says they are <strong>{r.subscriberName}</strong>
                  </p>
                  <p className="text-sm text-muted">{r.email}</p>
                </div>
                <button className="btn btn-primary btn-small" onClick={() => act(() => post(`/api/join-requests/${r.id}/approve`, { version: r.version }))}>
                  Approve
                </button>
                <button className="btn btn-danger btn-small" onClick={() => setRejecting({ kind: "join", id: r.id, version: r.version })}>
                  Reject
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {pending.length > 0 && (
        <>
          <h3 className="mt-4 text-xl">Payments to confirm</h3>
          <p className="text-sm text-muted">Match each one with the UPI reference in the bank app before confirming.</p>
          <ul className="panel mt-2">
            {pending.map((p) => (
              <li key={p.id} className="list-row flex-wrap">
                <div className="min-w-0 flex-1">
                  <p>
                    <strong>{p.payerName}</strong> paid <Money paise={p.amountPaise} className="font-semibold" />
                  </p>
                  <p className="text-sm text-muted num">
                    {formatDate(p.paidOn)} · UPI ref {p.upiRef}
                  </p>
                </div>
                <button className="btn btn-primary btn-small" onClick={() => act(() => post(`/api/payments/${p.id}/confirm`, { version: p.version }))}>
                  Confirm
                </button>
                <button className="btn btn-danger btn-small" onClick={() => setRejecting({ kind: "claim", id: p.id, version: p.version })}>
                  Reject
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <ReasonDialog
        open={!!rejecting}
        title={rejecting?.kind === "join" ? "Reject this join request?" : "Reject this payment?"}
        explain={rejecting?.kind === "join" ? "They can pick their name again from the join link." : "It won't count. The member sees it as rejected."}
        confirmLabel="Reject"
        onClose={() => setRejecting(null)}
        onConfirm={(reason) =>
          act(() =>
            rejecting?.kind === "join"
              ? post(`/api/join-requests/${rejecting.id}/reject`, { version: rejecting.version, reason })
              : post(`/api/payments/${rejecting?.id}/reject`, { version: rejecting?.version, reason }),
          )
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add / edit dialogs
// ---------------------------------------------------------------------------

function RemoveButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn-danger mr-auto" onClick={onClick}>
      Remove
    </button>
  );
}

function SubscriberDialog({ open, onClose, onSaved, editing, onRemove }: { open: boolean; onClose: () => void; onSaved: () => void; editing: Subscriber | null; onRemove: () => void }) {
  const [name, setName] = useState("");
  const [joinedOn, setJoinedOn] = useState(istToday());
  const [status, setStatus] = useState<"active" | "left">("active");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setJoinedOn(editing?.joinedOn ?? istToday());
    setStatus(editing?.status ?? "active");
    setError(null);
  }, [open, editing]);
  return (
    <Modal title={editing ? "Edit subscriber" : "Add subscriber"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            if (editing) await put(`/api/subscribers/${editing.id}`, { name, joinedOn, status, version: editing.version });
            else await post("/api/subscribers", { name, joinedOn, status });
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Name" hint="As members know them. Two people with one name? Add an initial.">
          {(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />}
        </Field>
        <Field label="Subscribed from" hint="Quarterly dues are raised automatically from the first quarter that starts on or after this date.">
          {(id) => <input id={id} type="date" className="input" value={joinedOn} onChange={(e) => setJoinedOn(e.target.value)} required />}
        </Field>
        <Field label="Status">
          {(id) => (
            <select id={id} className="input" value={status} onChange={(e) => setStatus(e.target.value as "active" | "left")}>
              <option value="active">Active</option>
              <option value="left">Left the club</option>
            </select>
          )}
        </Field>
        <Actions>
          {editing && <RemoveButton onClick={onRemove} />}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {editing ? "Save subscriber" : "Add subscriber"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function TeamDialog({ open, onClose, onSaved, editing, onRemove }: { open: boolean; onClose: () => void; onSaved: () => void; editing: OutsideTeam | null; onRemove: () => void }) {
  const [name, setName] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setContactName(editing?.contactName ?? "");
    setContactPhone(editing?.contactPhone ?? "");
    setError(null);
  }, [open, editing]);
  return (
    <Modal title={editing ? "Edit outside team" : "Add outside team"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const body = { name, contactName: contactName || null, contactPhone: contactPhone || null };
          try {
            if (editing) await put(`/api/outside-teams/${editing.id}`, { ...body, version: editing.version });
            else await post("/api/outside-teams", body);
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="Team name">
          {(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />}
        </Field>
        <Field label="Contact person (optional)">
          {(id) => <input id={id} className="input" value={contactName} onChange={(e) => setContactName(e.target.value)} maxLength={60} />}
        </Field>
        <Field label="Contact phone (optional)" hint="Shown to admins only.">
          {(id) => <input id={id} className="input" inputMode="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} maxLength={20} />}
        </Field>
        <Actions>
          {editing && <RemoveButton onClick={onRemove} />}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {editing ? "Save team" : "Add team"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function PlayerDialog({ open, onClose, onSaved, editing, onRemove }: { open: boolean; onClose: () => void; onSaved: () => void; editing: Player | null; onRemove: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setPhone(editing?.phone ?? "");
    setError(null);
  }, [open, editing]);
  return (
    <Modal title={editing ? "Edit unsubscribed player" : "Add unsubscribed player"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const body = { name, phone: phone || null };
          try {
            if (editing) await put(`/api/unsubscribed-players/${editing.id}`, { ...body, version: editing.version });
            else await post("/api/unsubscribed-players", body);
            onSaved();
            onClose();
          } catch (err) {
            if (err instanceof ApiFailure && err.code === "name_clash") {
              const existing = (err.details as { existing: { name: string; hasPhone: boolean }[] }).existing;
              setError(
                existing.some((x) => !x.hasPhone)
                  ? `${err.message} The existing ${existing[0]?.name} has no phone yet: edit them first and add it.`
                  : `${err.message}`,
              );
            } else setError(errorMessage(err));
          }
        }}
      >
        <Field label="Name">
          {(id) => <input id={id} className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required />}
        </Field>
        <Field label="Phone" hint="Optional, unless another player has the same name. Shown to admins only.">
          {(id) => <input id={id} className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} />}
        </Field>
        <Actions>
          {editing && <RemoveButton onClick={onRemove} />}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {editing ? "Save player" : "Add player"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function PersonRow({
  name,
  sub,
  balance,
  onOpen,
  actions,
}: {
  name: ReactNode;
  sub?: ReactNode;
  balance: Balance;
  onOpen: () => void;
  actions?: ReactNode;
}) {
  return (
    <li className="border-t border-line first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <button className="min-w-0 flex-1 text-left" onClick={onOpen}>
          <p className="truncate text-[17px] font-semibold">{name}</p>
          {sub && <p className="truncate text-sm text-muted">{sub}</p>}
        </button>
        <Money paise={Math.max(balance.balancePaise, 0)} className="font-semibold" />
        <BalanceChip status={balance.balanceStatus} />
        {actions && <div className="flex w-full justify-end gap-1 sm:w-auto">{actions}</div>}
      </div>
    </li>
  );
}

const TAB_LABEL: Record<Tab, string> = {
  subscribers: "Subscribers",
  teams: "Outside teams",
  players: "Unsubscribed players",
};

export function PeoplePage() {
  const { isAdmin } = useSession();
  const [tab, setTab] = useState<Tab>("subscribers");
  const subs = useApi<{ subscribers: Subscriber[] }>(tab === "subscribers" ? "/api/subscribers" : null);
  const teams = useApi<{ teams: OutsideTeam[] }>(tab === "teams" ? "/api/outside-teams" : null);
  const players = useApi<{ players: Player[] }>(tab === "players" ? "/api/unsubscribed-players" : null);

  const [ledger, setLedger] = useState<Target | null>(null);
  const [pay, setPay] = useState<Target | null>(null);
  const [record, setRecord] = useState<Target | null>(null);
  const [voiding, setVoiding] = useState<Target | null>(null);
  const [editSub, setEditSub] = useState<Subscriber | null | undefined>(undefined);
  const [editTeam, setEditTeam] = useState<OutsideTeam | null | undefined>(undefined);
  const [editPlayer, setEditPlayer] = useState<Player | null | undefined>(undefined);

  const reloadAll = () => {
    void subs.reload();
    void teams.reload();
    void players.reload();
  };
  const current = tab === "subscribers" ? subs : tab === "teams" ? teams : players;

  const adminActions = (t: Target, onEdit: () => void) =>
    isAdmin && (
      <>
        <button className="btn btn-secondary btn-small" onClick={() => setRecord(t)}>
          Record payment
        </button>
        {t.balancePaise > 0 && (
          <button className="btn btn-secondary btn-small" onClick={() => setPay(t)}>
            QR
          </button>
        )}
        <button className="btn btn-secondary btn-small" onClick={onEdit}>
          Edit
        </button>
      </>
    );

  return (
    <div>
      <h1 className="mb-6 text-4xl">People</h1>
      {isAdmin && <Queues onChanged={reloadAll} />}

      <div role="tablist" aria-label="People" className="mb-4 flex gap-1 rounded-lg border border-line bg-white p-1">
        {(Object.keys(TAB_LABEL) as Tab[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`flex-1 rounded-md px-2 py-2 font-display text-lg font-semibold leading-tight ${
              tab === t ? "bg-board text-white" : "text-muted hover:text-ink"
            }`}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {current.error && <ErrorNote message={current.error} onRetry={current.reload} />}
      {current.loading && !current.data && <Loading />}

      {tab === "subscribers" && subs.data && (
        <Section
          title={`${subs.data.subscribers.length} subscribers`}
          action={isAdmin && <button className="btn btn-primary" onClick={() => setEditSub(null)}>Add subscriber</button>}
        >
          {subs.data.subscribers.length === 0 ? (
            <Empty>No subscribers yet.</Empty>
          ) : (
            <ul className="panel">
              {subs.data.subscribers.map((s) => {
                const t: Target = { type: "subscriber", id: s.id, name: s.name, balancePaise: s.balancePaise };
                const login = s.hasLogin ? (isAdmin ? s.loginEmail : "Signed up") : s.loginPending ? "Waiting for approval" : "No login yet";
                return (
                  <PersonRow
                    key={s.id}
                    name={`${s.name}${s.status === "left" ? " (left)" : ""}`}
                    sub={login}
                    balance={s}
                    onOpen={() => setLedger(t)}
                    actions={adminActions(t, () => setEditSub(s))}
                  />
                );
              })}
            </ul>
          )}
        </Section>
      )}

      {tab === "teams" && teams.data && (
        <Section title="Outside teams" action={isAdmin && <button className="btn btn-primary" onClick={() => setEditTeam(null)}>Add team</button>}>
          {teams.data.teams.length === 0 ? (
            <Empty>No outside teams yet. They're added when one shares a slot with us.</Empty>
          ) : (
            <ul className="panel">
              {teams.data.teams.map((tm) => {
                const t: Target = { type: "outside_team", id: tm.id, name: tm.name, balancePaise: tm.balancePaise };
                return (
                  <PersonRow
                    key={tm.id}
                    name={tm.name}
                    sub={`${tm.playedOnDates.length ? `Played ${tm.playedOnDates.map((d) => formatDate(d, false)).join(", ")}` : "Not played yet"} · owed in total ${formatINR(tm.totalTheyOwePaise)}`}
                    balance={tm}
                    onOpen={() => setLedger(t)}
                    actions={adminActions(t, () => setEditTeam(tm))}
                  />
                );
              })}
            </ul>
          )}
        </Section>
      )}

      {tab === "players" && players.data && (
        <Section title="Unsubscribed players" action={isAdmin && <button className="btn btn-primary" onClick={() => setEditPlayer(null)}>Add player</button>}>
          {players.data.players.length === 0 ? (
            <Empty>No unsubscribed players yet. They're added from a match day.</Empty>
          ) : (
            <ul className="panel">
              {players.data.players.map((p) => {
                const t: Target = { type: "unsubscribed_player", id: p.id, name: p.name, balancePaise: p.balancePaise };
                return (
                  <PersonRow
                    key={p.id}
                    name={
                      <>
                        {p.name}
                        {isAdmin && p.phone ? <span className="ml-2 text-sm font-normal text-muted num">{p.phone}</span> : null}
                      </>
                    }
                    sub={`${p.playedOnDates.length} match${p.playedOnDates.length === 1 ? "" : "es"}${p.playedOnDates.length ? `, last ${formatDate(p.playedOnDates[p.playedOnDates.length - 1] ?? "", false)}` : ""}`}
                    balance={p}
                    onOpen={() => setLedger(t)}
                    actions={adminActions(t, () => setEditPlayer(p))}
                  />
                );
              })}
            </ul>
          )}
        </Section>
      )}

      {ledger && <LedgerDialog open payerType={ledger.type} payerId={ledger.id} onClose={() => setLedger(null)} onChanged={reloadAll} />}
      {pay && <PayDialog open payerType={pay.type} payerId={pay.id} onClose={() => setPay(null)} />}
      {record && (
        <RecordPaymentDialog
          open
          onClose={() => setRecord(null)}
          onSaved={reloadAll}
          payerType={record.type}
          payerId={record.id}
          payerName={record.name}
          suggestedPaise={record.balancePaise}
        />
      )}
      <ReasonDialog
        open={!!voiding}
        title={`Remove ${voiding?.name ?? ""}?`}
        explain="Only for entries made by mistake. Anyone with match days or money records can't be removed; mark a subscriber as Left instead."
        confirmLabel="Remove"
        onClose={() => setVoiding(null)}
        onConfirm={async (reason) => {
          if (!voiding) return;
          const path = voiding.type === "subscriber" ? "subscribers" : voiding.type === "outside_team" ? "outside-teams" : "unsubscribed-players";
          await del(`/api/${path}/${voiding.id}`, { reason });
          reloadAll();
        }}
      />
      <SubscriberDialog
        open={editSub !== undefined}
        editing={editSub ?? null}
        onClose={() => setEditSub(undefined)}
        onSaved={reloadAll}
        onRemove={() => {
          if (editSub) setVoiding({ type: "subscriber", id: editSub.id, name: editSub.name, balancePaise: editSub.balancePaise });
          setEditSub(undefined);
        }}
      />
      <TeamDialog
        open={editTeam !== undefined}
        editing={editTeam ?? null}
        onClose={() => setEditTeam(undefined)}
        onSaved={reloadAll}
        onRemove={() => {
          if (editTeam) setVoiding({ type: "outside_team", id: editTeam.id, name: editTeam.name, balancePaise: editTeam.balancePaise });
          setEditTeam(undefined);
        }}
      />
      <PlayerDialog
        open={editPlayer !== undefined}
        editing={editPlayer ?? null}
        onClose={() => setEditPlayer(undefined)}
        onSaved={reloadAll}
        onRemove={() => {
          if (editPlayer) setVoiding({ type: "unsubscribed_player", id: editPlayer.id, name: editPlayer.name, balancePaise: editPlayer.balancePaise });
          setEditPlayer(undefined);
        }}
      />
    </div>
  );
}
