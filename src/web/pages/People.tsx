import { useEffect, useState, type ReactNode } from "react";
import { formatDate, formatINR, istToday, paiseToInput, parseRupees, subscriptionShare, type PayerType } from "../../shared/domain";
import { ApiFailure, del, errorMessage, post, put, useApi } from "../api";
import { LedgerDialog, PayDialog, ReasonDialog, RecordPaymentDialog } from "../components/dialogs";
import { Actions, BalanceChip, Empty, ErrorNote, Field, FormError, Loading, Modal, Money, QuarterChip, Section } from "../components/ui";
import { useSession } from "../session";
import type { Balance, OutsideTeam, Player, QuarterInfo, SharePreview, Subscriber } from "../types";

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

type QuarterChoice = "owes" | "paid" | "skip";
/** Shared mode, joining part-way: share the whole quarter, only the slots from their date, or not this quarter. */
type ShareChoice = "full" | "from" | "skip";

/** What the admin sees before adding someone to a shared quarter. */
function ShareNote({ preview, choice, from }: { preview: SharePreview | null; choice: "full" | "from"; from: string }) {
  if (!preview) return <p className="mt-3 text-sm text-muted">Working out the shares…</p>;
  if (preview.matches === 0) {
    return (
      <p className="mt-3 text-sm">
        No slots booked {choice === "from" ? `from ${formatDate(from, false)} ` : ""}this quarter, so nothing to pay for now. Their share updates if
        slots are added.
      </p>
    );
  }
  const less = preview.fullShareAfterPaise - preview.sharePaise;
  const drop = preview.fullShareNowPaise - preview.fullShareAfterPaise;
  return (
    <div className="mt-3 rounded-lg border border-line bg-pavilion p-3 text-sm">
      <p className="text-base">
        Owes <strong className="num">{formatINR(preview.sharePaise)}</strong> for {preview.matches} of {preview.totalMatches} slot
        {preview.totalMatches === 1 ? "" : "s"}
        {choice === "from" ? ` (from ${formatDate(from, false)})` : ""}.
      </p>
      {choice === "from" && less > 0 && (
        <p className="mt-1">
          That's <span className="num">{formatINR(less)}</span> less than someone in for the whole quarter (
          <span className="num">{formatINR(preview.fullShareAfterPaise)}</span>).
        </p>
      )}
      <p className="mt-1">
        {drop > 0 ? (
          <>
            Everyone in for the whole quarter goes from <span className="num">{formatINR(preview.fullShareNowPaise)}</span> to{" "}
            <span className="num">{formatINR(preview.fullShareAfterPaise)}</span>. Anyone who has already paid{" "}
            <span className="num">{formatINR(preview.fullShareNowPaise)}</span> will be <span className="num">{formatINR(drop)}</span> in credit.
          </>
        ) : (
          <>
            Everyone else's share stays <span className="num">{formatINR(preview.fullShareNowPaise)}</span>.
          </>
        )}
      </p>
    </div>
  );
}

function SubscriberDialog({
  open,
  onClose,
  onSaved,
  editing,
  onRemove,
  quarter,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  editing: Subscriber | null;
  onRemove: () => void;
  quarter: QuarterInfo | null;
}) {
  const [name, setName] = useState("");
  const [joinedOn, setJoinedOn] = useState(istToday());
  const [status, setStatus] = useState<"active" | "left">("active");
  const [thisQuarter, setThisQuarter] = useState<QuarterChoice>("owes");
  const [shareChoice, setShareChoice] = useState<ShareChoice | null>(null);
  const [alreadyPaid, setAlreadyPaid] = useState(false);
  const [paidMode, setPaidMode] = useState<"cash" | "upi" | "bank">("upi");
  const [paidAmount, setPaidAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shared = quarter?.mode === "ground_share";
  // Shared mode: what everyone's share becomes once this person joins the split.
  const shareWithThem = quarter && shared ? subscriptionShare(quarter.totalPaise, quarter.subscriberCount + 1) : null;
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setJoinedOn(editing?.joinedOn ?? istToday());
    setStatus(editing?.status ?? "active");
    setThisQuarter("owes");
    setShareChoice(null);
    setAlreadyPaid(false);
    setPaidMode("upi");
    setPaidAmount("");
    setError(null);
  }, [open, editing]);
  // Subscribed for the whole quarter: the quarter is owed either way, so "don't charge" isn't offered.
  const wholeQuarter = !!quarter && joinedOn <= quarter.start;
  const choice: QuarterChoice = wholeQuarter && thisQuarter === "skip" ? "owes" : thisQuarter;
  const askQuarter = !editing && status === "active" && !!quarter && joinedOn <= quarter.end;
  const canCharge = shared || quarter?.feePaise != null;
  // Shared mode: joining from the quarter's start means the whole quarter; part-way, the admin chooses.
  const share: ShareChoice | null = wholeQuarter ? "full" : shareChoice;
  const previewPath =
    open && !editing && shared && askQuarter && (share === "full" || share === "from")
      ? `/api/subscribers/share-preview${share === "from" ? `?from=${joinedOn}` : ""}`
      : null;
  const { data: preview } = useApi<SharePreview>(previewPath);
  const suggestedPaid = shared ? (preview?.sharePaise ?? shareWithThem) : (quarter?.feePaise ?? null);
  return (
    <Modal title={editing ? "Edit subscriber" : "Add subscriber"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          let quarterFields = {};
          if (!editing && askQuarter && shared && quarter) {
            if (!share) return setError(`Choose how they share the ${quarter.label} subscription.`);
            if (share === "skip") quarterFields = { thisQuarter: "skip" };
            else {
              const paidPaise = alreadyPaid ? parseRupees(paidAmount || (suggestedPaid !== null ? paiseToInput(suggestedPaid) : "")) : null;
              if (alreadyPaid && !paidPaise) return setError("Enter how much they paid, e.g. 1500.");
              quarterFields = {
                thisQuarter: alreadyPaid ? "paid" : "owes",
                ...(share === "from" ? { sharesFrom: joinedOn } : {}),
                paidMode,
                ...(paidPaise ? { paidPaise } : {}),
              };
            }
          } else if (!editing && askQuarter && canCharge) {
            const paidPaise = choice === "paid" ? parseRupees(paidAmount || (suggestedPaid !== null ? paiseToInput(suggestedPaid) : "")) : null;
            if (choice === "paid" && !paidPaise) return setError("Enter how much they paid, e.g. 1500.");
            quarterFields = { thisQuarter: choice, paidMode, ...(paidPaise ? { paidPaise } : {}) };
          }
          setBusy(true);
          try {
            if (editing) await put(`/api/subscribers/${editing.id}`, { name, joinedOn, status, version: editing.version });
            else await post("/api/subscribers", { name, joinedOn, status, ...quarterFields });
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
        <Field
          label="Subscribed from"
          hint={
            shared
              ? "They share every quarter from this date on. Part-way through this quarter? You'll choose below how much of it they share."
              : "From the next quarter on, the subscription is charged automatically on the quarter's first day."
          }
        >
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
        {askQuarter && quarter && shared && (
          <fieldset className="mb-4">
            <legend className="field-label">{quarter.label} subscription</legend>
            {wholeQuarter ? (
              <p className="text-sm text-muted">From the start of the quarter, so they share all {quarter.slotCount} slots equally.</p>
            ) : (
              <div className="grid gap-2">
                {(
                  [
                    ["full", "Full quarter", `An equal share of all ${quarter.slotCount} slots this quarter`],
                    ["from", "Only the slots they play", `Slots from ${formatDate(joinedOn, false)} on, split with everyone in that day`],
                    ["skip", "Don't charge this quarter", "They start sharing next quarter"],
                  ] as [ShareChoice, string, string][]
                ).map(([value, label, hint]) => (
                  <label
                    key={value}
                    className="flex items-start gap-3 rounded-md border border-line px-3 py-2 has-checked:border-outfield has-checked:bg-paid-bg"
                  >
                    <input
                      type="radio"
                      name="shareChoice"
                      className="mt-1 size-5 accent-outfield"
                      checked={share === value}
                      onChange={() => setShareChoice(value)}
                    />
                    <span>
                      <span className="block font-semibold">{label}</span>
                      <span className="block text-sm text-muted">{hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {(share === "full" || share === "from") && (
              <>
                <ShareNote preview={preview} choice={share} from={joinedOn} />
                <label className="mt-3 flex items-center gap-2">
                  <input type="checkbox" className="size-5 accent-outfield" checked={alreadyPaid} onChange={(e) => setAlreadyPaid(e.target.checked)} />
                  They've already paid
                </label>
                {alreadyPaid && (
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <Field label="Amount paid (₹)">
                      {(id) => (
                        <input
                          id={id}
                          className="input num"
                          inputMode="decimal"
                          value={paidAmount || (suggestedPaid !== null ? paiseToInput(suggestedPaid) : "")}
                          onChange={(e) => setPaidAmount(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Paid by">
                      {(id) => (
                        <select id={id} className="input" value={paidMode} onChange={(e) => setPaidMode(e.target.value as typeof paidMode)}>
                          <option value="upi">UPI</option>
                          <option value="cash">Cash</option>
                          <option value="bank">Bank transfer</option>
                        </select>
                      )}
                    </Field>
                  </div>
                )}
              </>
            )}
          </fieldset>
        )}
        {askQuarter && quarter && !shared && (
          <fieldset className="mb-4">
            <legend className="field-label">
              {quarter.label} subscription
              {!shared && quarter.feePaise != null ? ` (${formatINR(quarter.feePaise)})` : ""}
            </legend>
            {!canCharge ? (
              <p className="text-sm text-muted">Set the quarterly fee in Settings first. Then charge this quarter from the subscriber list.</p>
            ) : (
              <>
                {shared && shareWithThem !== null && (
                  <p className="mb-2 text-sm">
                    {quarter.slotCount === 0
                      ? "No slots booked this quarter yet, so nothing to share."
                      : `${quarter.slotCount} slots, ${formatINR(quarter.totalPaise)} ÷ ${quarter.subscriberCount + 1} subscribers = ${formatINR(shareWithThem)} each once they join.`}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ["owes", shared ? "Shares the cost" : "Owes it"],
                      ["paid", "Already paid"],
                      ...(wholeQuarter ? [] : [["skip", "Don't charge this quarter"]]),
                    ] as [QuarterChoice, string][]
                  ).map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 has-checked:border-outfield has-checked:bg-paid-bg">
                      <input type="radio" name="thisQuarter" className="size-5 accent-outfield" checked={choice === value} onChange={() => setThisQuarter(value)} />
                      {label}
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-sm text-muted">
                  {wholeQuarter
                    ? "Subscribed for the whole quarter, so this quarter is owed."
                    : shared
                      ? "Joined part-way through: they pay an equal share unless you choose not to charge them."
                      : "Joined part-way through the quarter, so you decide."}
                </p>
                {choice === "paid" && (
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <Field label="Amount paid (₹)">
                      {(id) => (
                        <input
                          id={id}
                          className="input num"
                          inputMode="decimal"
                          value={paidAmount || (suggestedPaid !== null ? paiseToInput(suggestedPaid) : "")}
                          onChange={(e) => setPaidAmount(e.target.value)}
                        />
                      )}
                    </Field>
                    <Field label="Paid by">
                      {(id) => (
                        <select id={id} className="input" value={paidMode} onChange={(e) => setPaidMode(e.target.value as typeof paidMode)}>
                          <option value="upi">UPI</option>
                          <option value="cash">Cash</option>
                          <option value="bank">Bank transfer</option>
                        </select>
                      )}
                    </Field>
                  </div>
                )}
              </>
            )}
          </fieldset>
        )}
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
  chip,
  onOpen,
  actions,
}: {
  name: ReactNode;
  sub?: ReactNode;
  balance: Balance;
  /** Replaces the overall balance chip (subscribers show this quarter's subscription instead). */
  chip?: ReactNode;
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
        {chip ?? <BalanceChip status={balance.balanceStatus} />}
        {actions && <div className="flex w-full justify-end gap-1 sm:w-auto">{actions}</div>}
      </div>
    </li>
  );
}

/** This quarter at a glance: who has paid the subscription, and what is left to collect. */
function SubscriptionSummary({
  quarter,
  subscribers,
  isAdmin,
  onChargeRest,
}: {
  quarter: QuarterInfo;
  subscribers: Subscriber[];
  isAdmin: boolean;
  onChargeRest: (rest: Subscriber[]) => void;
}) {
  const active = subscribers.filter((s) => s.status === "active");
  const count = (st: string) => active.filter((s) => s.quarterFee.status === st).length;
  const toCollect = active.reduce((sum, s) => sum + (s.quarterFee.status === "not_charged" ? 0 : s.quarterFee.feePaise - s.quarterFee.paidPaise), 0);
  const notCharged = active.filter((s) => s.quarterFee.status === "not_charged");
  return (
    <div className="panel mb-4 p-4">
      <p className="font-display text-2xl font-semibold">
        {quarter.label} subscription
        {quarter.feePaise ? ` · ${formatINR(quarter.feePaise)} ${quarter.partCount > 0 ? "for the whole quarter" : "each"}` : ""}
      </p>
      {quarter.mode === "ground_share" && (
        <p className="mt-1 text-sm text-muted">
          {quarter.slotCount === 0
            ? "No slots booked this quarter yet, so nothing to share."
            : quarter.partCount > 0
              ? `${quarter.slotCount} slot${quarter.slotCount === 1 ? "" : "s"} booked, ${formatINR(quarter.totalPaise)} in ground fees. Each slot is split equally between whoever is in that day: ${quarter.subscriberCount - quarter.partCount} for the whole quarter, ${quarter.partCount} from a later date.`
              : `${quarter.slotCount} slot${quarter.slotCount === 1 ? "" : "s"} booked, ${formatINR(quarter.totalPaise)} in ground fees, split equally between ${quarter.subscriberCount} subscriber${quarter.subscriberCount === 1 ? "" : "s"}.`}
          {quarter.slotCount > 0 &&
            quarter.roundingExtraPaise > 0 &&
            ` Each share is rounded up to whole rupees, which brings in ${formatINR(quarter.roundingExtraPaise)} extra for the club fund.`}
        </p>
      )}
      {quarter.feePaise == null ? (
        <p className="mt-1 text-muted">
          No quarterly fee yet. {isAdmin ? "Set it in Settings, then charge this quarter here." : "An admin will set it."}
        </p>
      ) : (
        <>
          <p className="mt-1">
            <span className="text-paid font-semibold">{count("paid")} paid</span>
            {" · "}
            <span className="text-partial font-semibold">{count("partial")} part paid</span>
            {" · "}
            <span className="text-unpaid font-semibold">{count("unpaid")} not paid</span>
            {notCharged.length > 0 && (
              <>
                {" · "}
                <span className="text-muted">{notCharged.length} not charged</span>
              </>
            )}
          </p>
          <p className="mt-1 text-muted">
            {toCollect > 0 ? `${formatINR(toCollect)} still to collect for ${quarter.label}.` : `Nothing left to collect for ${quarter.label}.`}
          </p>
          {isAdmin && notCharged.length > 0 && quarter.mode === "fixed" && (
            <button className="btn btn-secondary mt-3" onClick={() => onChargeRest(notCharged)}>
              Charge {quarter.shortLabel} to {notCharged.length} not charged
            </button>
          )}
        </>
      )}
    </div>
  );
}

function ChargeQuarterDialog({
  quarter,
  subscribers,
  single,
  onClose,
  onDone,
}: {
  quarter: QuarterInfo;
  subscribers: Subscriber[] | null;
  /** One person picked from the list: charge them even if a charge was removed before. */
  single: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setError(null), [subscribers]);
  const n = subscribers?.length ?? 0;
  return (
    <Modal title={`Charge ${quarter.label}`} open={!!subscribers} onClose={onClose}>
      <p className="mb-3">
        Charge the {quarter.label} subscription{quarter.feePaise != null ? ` of ${formatINR(quarter.feePaise)}` : ""} to:
      </p>
      <ul className="mb-4 list-disc pl-5">
        {subscribers?.map((s) => <li key={s.id}>{s.name}</li>)}
      </ul>
      <p className="mb-4 text-sm text-muted">
        {single
          ? "You can remove the charge later from their statement."
          : "Anyone whose charge for this quarter was removed before is left out. You can remove a charge later from a statement."}
      </p>
      <FormError message={error} />
      <Actions>
        <button className="btn btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              if (single && subscribers?.[0]) {
                await post("/api/charges", {
                  payerType: "subscriber",
                  payerId: subscribers[0].id,
                  kind: "quarter_fee",
                  quarter: quarter.quarter,
                  amountPaise: quarter.feePaise,
                });
              } else {
                await post(`/api/quarters/${quarter.quarter}/raise-dues`, { includeJoinedDuringQuarter: true });
              }
              onDone();
              onClose();
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          Charge {n} {n === 1 ? "subscriber" : "subscribers"}
        </button>
      </Actions>
    </Modal>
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
  const subs = useApi<{ subscribers: Subscriber[]; quarter: QuarterInfo }>(tab === "subscribers" ? "/api/subscribers" : null);
  const teams = useApi<{ teams: OutsideTeam[] }>(tab === "teams" ? "/api/outside-teams" : null);
  const players = useApi<{ players: Player[] }>(tab === "players" ? "/api/unsubscribed-players" : null);

  const [ledger, setLedger] = useState<Target | null>(null);
  const [pay, setPay] = useState<Target | null>(null);
  const [record, setRecord] = useState<Target | null>(null);
  const [voiding, setVoiding] = useState<Target | null>(null);
  const [editSub, setEditSub] = useState<Subscriber | null | undefined>(undefined);
  const [editTeam, setEditTeam] = useState<OutsideTeam | null | undefined>(undefined);
  const [editPlayer, setEditPlayer] = useState<Player | null | undefined>(undefined);
  const [charging, setCharging] = useState<{ subs: Subscriber[]; single: boolean } | null>(null);
  const [onlyToCollect, setOnlyToCollect] = useState(false);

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
          {subs.data.subscribers.length > 0 && (
            <SubscriptionSummary quarter={subs.data.quarter} subscribers={subs.data.subscribers} isAdmin={isAdmin} onChargeRest={(rest) => setCharging({ subs: rest, single: false })} />
          )}
          {subs.data.subscribers.length > 0 && (
            <label className="mb-3 flex items-center gap-2">
              <input type="checkbox" className="size-5 accent-outfield" checked={onlyToCollect} onChange={(e) => setOnlyToCollect(e.target.checked)} />
              Show only who still has to pay
            </label>
          )}
          {subs.data.subscribers.length === 0 ? (
            <Empty>No subscribers yet.</Empty>
          ) : (
            <ul className="panel">
              {subs.data.subscribers
                .filter((s) => !onlyToCollect || s.balancePaise > 0)
                .map((s) => {
                  const q = subs.data!.quarter;
                  const t: Target = { type: "subscriber", id: s.id, name: s.name, balancePaise: s.balancePaise };
                  const login = s.hasLogin ? (isAdmin ? s.loginEmail : "Signed up") : s.loginPending ? "Waiting for approval" : "No login yet";
                  const thisQuarterDue = s.quarterFee.status === "not_charged" ? 0 : s.quarterFee.feePaise - s.quarterFee.paidPaise;
                  const otherDue = s.balancePaise - thisQuarterDue;
                  const canCharge = isAdmin && s.status === "active" && s.quarterFee.status === "not_charged" && !!q.feePaise;
                  return (
                    <PersonRow
                      key={s.id}
                      name={`${s.name}${s.status === "left" ? " (left)" : ""}`}
                      sub={
                        <>
                          {login}
                          {s.sharesFrom && s.sharesFrom > q.start && s.sharesFrom <= q.end && (
                            <span> · shares from {formatDate(s.sharesFrom, false)}</span>
                          )}
                          {otherDue > 0 && <span className="text-unpaid"> · {formatINR(otherDue)} other dues</span>}
                        </>
                      }
                      balance={s}
                      chip={s.status === "active" ? <QuarterChip status={s.quarterFee.status} months={q.shortLabel} /> : undefined}
                      onOpen={() => setLedger(t)}
                      actions={
                        isAdmin && (
                          <>
                            {canCharge && (
                              <button className="btn btn-secondary btn-small" onClick={() => setCharging({ subs: [s], single: true })}>
                                Charge {q.shortLabel}
                              </button>
                            )}
                            {adminActions(t, () => setEditSub(s))}
                          </>
                        )
                      }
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
      {subs.data && (
        <ChargeQuarterDialog quarter={subs.data.quarter} subscribers={charging?.subs ?? null} single={!!charging?.single} onClose={() => setCharging(null)} onDone={reloadAll} />
      )}
      <SubscriberDialog
        open={editSub !== undefined}
        editing={editSub ?? null}
        quarter={subs.data?.quarter ?? null}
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
