import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  endOfNextQuarter,
  formatDate,
  formatINR,
  formatTime,
  istToday,
  MAX_BULK_SLOTS,
  paiseToInput,
  parseRupees,
  type GroundFees,
  weekdayOf,
  WEEKDAYS,
  weeklyDates,
} from "../../shared/domain";
import { del, errorMessage, post, put, useApi } from "../api";
import { ReasonDialog } from "../components/dialogs";
import { Actions, Empty, ErrorNote, Field, FormError, Loading, Modal, Section, SlotChip, SlotWhen } from "../components/ui";
import { useSession } from "../session";
import type { SlotItem } from "../types";

function SlotDialog({
  open,
  onClose,
  onSaved,
  editing,
  groundFees,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  editing: SlotItem | null;
  groundFees: GroundFees | null;
}) {
  const [slotDate, setSlotDate] = useState("");
  const [startTime, setStartTime] = useState("07:00");
  const [endTime, setEndTime] = useState("");
  const [ground, setGround] = useState("");
  const [fee, setFee] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setSlotDate(editing?.slotDate ?? "");
    setStartTime(editing?.startTime ?? "07:00");
    setEndTime(editing?.endTime ?? "");
    setGround(editing?.ground ?? "");
    setFee(editing ? paiseToInput(editing.groundFeePaise) : groundFees?.ourTeamsPaise != null ? paiseToInput(groundFees.ourTeamsPaise) : "");
    setNotes(editing?.notes ?? "");
    setError(null);
  }, [open, editing]);
  return (
    <Modal title={editing ? "Edit slot" : "Book a slot"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const groundFeePaise = parseRupees(fee);
          if (groundFeePaise === null) return setError("Enter the ground fee, e.g. 3000.");
          const body = { slotDate, startTime, endTime: endTime || null, ground: ground || null, groundFeePaise, notes: notes || null };
          try {
            if (editing) await put(`/api/slots/${editing.id}`, { ...body, version: editing.version });
            else await post("/api/slots", body);
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="Date">{(id) => <input id={id} type="date" className="input" value={slotDate} onChange={(e) => setSlotDate(e.target.value)} required />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">{(id) => <input id={id} type="time" className="input" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />}</Field>
          <Field label="Ends (optional)">{(id) => <input id={id} type="time" className="input" value={endTime} onChange={(e) => setEndTime(e.target.value)} />}</Field>
        </div>
        <Field label="Ground (optional)">{(id) => <input id={id} className="input" value={ground} onChange={(e) => setGround(e.target.value)} maxLength={80} />}</Field>
        <Field
          label="Ground fee (₹)"
          hint={
            editing?.status === "played"
              ? "Changing it recalculates what outside teams owe."
              : groundFees?.withOutsidePaise != null
                ? `For our teams only. It switches to ${formatINR(groundFees.withOutsidePaise)} if an outside team joins the match day.`
                : undefined
          }
        >
          {(id) => <input id={id} className="input num" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} required />}
        </Field>
        <Field label="Notes (optional)">{(id) => <input id={id} className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />}</Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {editing ? "Save slot" : "Book slot"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

/** The club's usual slot: the most common weekday and start time so far, else Sunday 2 PM. */
function usualSlot(slots: SlotItem[]) {
  const regular = slots.filter((s) => s.display !== "cancelled" && !s.movedFromDate);
  const counts = new Map<string, number>();
  for (const s of regular) {
    const key = `${weekdayOf(s.slotDate)}|${s.startTime}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!best) return { weekday: 0, startTime: "14:00", endTime: "", ground: "", fee: "" };
  const [weekday, startTime] = best.split("|") as [string, string];
  const latest = regular
    .filter((s) => `${weekdayOf(s.slotDate)}|${s.startTime}` === best)
    .sort((a, b) => b.slotDate.localeCompare(a.slotDate))[0];
  return {
    weekday: Number(weekday),
    startTime,
    endTime: latest?.endTime ?? "",
    ground: latest?.ground ?? "",
    fee: latest ? paiseToInput(latest.groundFeePaise) : "",
  };
}

function WeeklySlotsDialog({
  open,
  slots,
  groundFees,
  onClose,
  onSaved,
}: {
  open: boolean;
  slots: SlotItem[];
  groundFees: GroundFees | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [weekday, setWeekday] = useState(0);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [startTime, setStartTime] = useState("14:00");
  const [endTime, setEndTime] = useState("");
  const [ground, setGround] = useState("");
  const [fee, setFee] = useState("");
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const usual = usualSlot(slots);
    const today = istToday();
    setWeekday(usual.weekday);
    setFrom(today);
    setUntil(endOfNextQuarter(today));
    setStartTime(usual.startTime);
    setEndTime(usual.endTime);
    setGround(usual.ground);
    setFee(groundFees?.ourTeamsPaise != null ? paiseToInput(groundFees.ourTeamsPaise) : usual.fee);
    setLeft(new Set());
    setError(null);
    // Defaults are taken once, when the dialog opens, so a reload behind it doesn't wipe what the admin typed.
  }, [open]);

  const dates = useMemo(() => weeklyDates(from, until, weekday), [from, until, weekday]);
  const tooMany = dates.length > MAX_BULK_SLOTS;
  const booked = useMemo(
    () => new Set(slots.filter((s) => s.display !== "cancelled" && s.startTime === startTime).map((s) => s.slotDate)),
    [slots, startTime],
  );
  const chosen = tooMany ? [] : dates.filter((d) => !booked.has(d) && !left.has(d));
  const feePaise = parseRupees(fee);
  const dayName = WEEKDAYS[weekday] ?? "day";

  const toggle = (d: string) =>
    setLeft((prev) => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d);
      else next.add(d);
      return next;
    });

  return (
    <Modal title="Book weekly slots" open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (feePaise === null) return setError("Enter the ground fee for each slot, e.g. 3000.");
          if (chosen.length === 0) return setError("There are no dates to book. Change the dates or tick some.");
          setBusy(true);
          setError(null);
          try {
            const res = await post<{ created: { id: string; slotDate: string }[]; skipped: string[] }>("/api/slots/bulk", {
              dates: chosen,
              startTime,
              endTime: endTime || null,
              ground: ground || null,
              groundFeePaise: feePaise,
              notes: null,
            });
            const n = res.created.length;
            const extra = res.skipped.length ? ` ${res.skipped.length} already booked, left as they were.` : "";
            onSaved(`Booked ${n} ${n === 1 ? "slot" : "slots"}.${extra}`);
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Every">
          {(id) => (
            <select id={id} className="input" value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {WEEKDAYS.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From">{(id) => <input id={id} type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} required />}</Field>
          <Field label="Until">{(id) => <input id={id} type="date" className="input" value={until} min={from} onChange={(e) => setUntil(e.target.value)} required />}</Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">{(id) => <input id={id} type="time" className="input" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />}</Field>
          <Field label="Ends (optional)">{(id) => <input id={id} type="time" className="input" value={endTime} onChange={(e) => setEndTime(e.target.value)} />}</Field>
        </div>
        <Field label="Ground (optional)">{(id) => <input id={id} className="input" value={ground} onChange={(e) => setGround(e.target.value)} maxLength={80} />}</Field>
        <Field
          label="Ground fee for each slot (₹)"
          hint={
            groundFees?.withOutsidePaise != null
              ? `For our teams only. A slot switches to ${formatINR(groundFees.withOutsidePaise)} if an outside team joins its match day.`
              : undefined
          }
        >
          {(id) => <input id={id} className="input num" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} required />}
        </Field>

        <fieldset className="mb-4">
          <legend className="field-label">
            {dayName}s at {formatTime(startTime)}
          </legend>
          {tooMany ? (
            <p className="text-sm text-unpaid">That's more than {MAX_BULK_SLOTS} weeks. Pick a shorter range, up to a year at a time.</p>
          ) : dates.length === 0 ? (
            <p className="text-sm text-muted">No {dayName}s between those dates.</p>
          ) : (
            <>
              <p className="mb-2 text-sm text-muted">Untick any date the ground isn't available.</p>
              <ul className="max-h-64 overflow-y-auto rounded-md border border-line">
                {dates.map((d) => {
                  const already = booked.has(d);
                  return (
                    <li key={d} className="border-t border-line first:border-t-0">
                      <label className={`flex items-center gap-3 px-3 py-2 ${already ? "text-muted" : ""}`}>
                        <input
                          type="checkbox"
                          className="size-5 accent-outfield"
                          checked={!already && !left.has(d)}
                          disabled={already}
                          onChange={() => toggle(d)}
                        />
                        <span className="flex-1">{formatDate(d)}</span>
                        {already && <span className="text-sm">Already booked</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </fieldset>

        {chosen.length > 0 && feePaise !== null && (
          <p className="mb-2 text-sm">
            {chosen.length} {chosen.length === 1 ? "slot" : "slots"} · {formatINR(chosen.length * feePaise)} in ground fees in total
          </p>
        )}
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || chosen.length === 0}>
            {busy ? "Booking…" : `Book ${chosen.length} ${chosen.length === 1 ? "slot" : "slots"}`}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function CancelDialog({ slot, onClose, onSaved }: { slot: SlotItem | null; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState("");
  const [start, setStart] = useState("07:00");
  const [end, setEnd] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (slot) {
      setDate("");
      setStart(slot.startTime);
      setEnd(slot.endTime ?? "");
      setReason("");
      setError(null);
    }
  }, [slot]);
  return (
    <Modal title="Cancel and move the slot" open={!!slot} onClose={onClose}>
      <p className="mb-4 text-muted">Enter the new slot the ground gave you. The fee and its payment move to it, and so does a scheduled match day.</p>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!slot) return;
          try {
            await post(`/api/slots/${slot.id}/cancel`, { newSlotDate: date, newStartTime: start, newEndTime: end || null, reason, version: slot.version });
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="New date">{(id) => <input id={id} type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} required />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts">{(id) => <input id={id} type="time" className="input" value={start} onChange={(e) => setStart(e.target.value)} required />}</Field>
          <Field label="Ends (optional)">{(id) => <input id={id} type="time" className="input" value={end} onChange={(e) => setEnd(e.target.value)} />}</Field>
        </div>
        <Field label="Why was it cancelled?">{(id) => <input id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} required />}</Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Keep the slot
          </button>
          <button type="submit" className="btn btn-primary">
            Cancel and move
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function GroundPaymentDialog({ slot, onClose, onSaved }: { slot: SlotItem | null; onClose: () => void; onSaved: () => void }) {
  const [amount, setAmount] = useState("");
  const [spentOn, setSpentOn] = useState(istToday());
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (slot) {
      setAmount(paiseToInput(Math.max(slot.groundFeePaise - slot.groundPaidPaise, 0)));
      setSpentOn(istToday());
      setError(null);
    }
  }, [slot]);
  return (
    <Modal title="Record ground payment" open={!!slot} onClose={onClose}>
      {slot && (
        <p className="mb-4 text-muted">
          For the game on {formatDate(slot.slotDate)} (fee {formatINR(slot.groundFeePaise)}).
        </p>
      )}
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!slot) return;
          const amountPaise = parseRupees(amount);
          if (!amountPaise) return setError("Enter the amount paid to the ground.");
          try {
            await post("/api/expenses", { category: "ground", amountPaise, spentOn, slotId: slot.id });
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="Amount paid (₹)">{(id) => <input id={id} className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
        <Field label="Date paid">{(id) => <input id={id} type="date" className="input" value={spentOn} max={istToday()} onChange={(e) => setSpentOn(e.target.value)} />}</Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            Record ground payment
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

function SlotRow({ s, admin, onEdit, onPay, onCancel, onRemove }: { s: SlotItem; admin: boolean; onEdit: () => void; onPay: () => void; onCancel: () => void; onRemove: () => void }) {
  const cancelled = s.display === "cancelled";
  const unpaid = s.groundFeePaise - s.groundPaidPaise;
  return (
    <li className="border-t border-line first:border-t-0 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className={`font-semibold ${cancelled ? "line-through text-muted" : ""}`}>
            <SlotWhen date={s.slotDate} start={s.startTime} end={s.endTime} />
          </p>
          <p className="text-sm text-muted">
            {s.ground ? `${s.ground} · ` : ""}fee {formatINR(s.groundFeePaise)}
            {!cancelled && (unpaid <= 0 ? " · ground paid" : s.groundPaidPaise > 0 ? ` · ${formatINR(unpaid)} still to pay the ground` : " · ground not paid yet")}
          </p>
          {cancelled && (
            <p className="text-sm text-muted">
              {s.cancelReason}
              {s.movedToDate ? ` · moved to ${formatDate(s.movedToDate, false)}` : ""}
            </p>
          )}
          {s.movedFromDate && <p className="text-sm text-muted">Replaces the cancelled {formatDate(s.movedFromDate, false)} slot</p>}
          {s.matchDayId && (
            <Link to={`/matches/${s.matchDayId}`} className="text-sm font-semibold text-outfield underline">
              Match day
            </Link>
          )}
        </div>
        <SlotChip display={s.display} />
      </div>
      {admin && !cancelled && (
        <div className="mt-2 flex flex-wrap justify-end gap-1">
          {unpaid > 0 && !s.movedFromDate && (
            <button className="btn btn-secondary btn-small" onClick={onPay}>
              Record ground payment
            </button>
          )}
          <button className="btn btn-secondary btn-small" onClick={onEdit}>
            Edit
          </button>
          {s.status === "booked" && (
            <button className="btn btn-secondary btn-small" onClick={onCancel}>
              Cancel and move
            </button>
          )}
          {!s.matchDayId && s.groundPaidPaise === 0 && (
            <button className="btn btn-secondary btn-small" onClick={onRemove}>
              Remove
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function SlotsPage() {
  const { isAdmin } = useSession();
  const { data, error, loading, reload } = useApi<{ slots: SlotItem[]; groundFees: GroundFees }>("/api/slots");
  const [editing, setEditing] = useState<SlotItem | null | undefined>(undefined);
  const [cancelling, setCancelling] = useState<SlotItem | null>(null);
  const [paying, setPaying] = useState<SlotItem | null>(null);
  const [removing, setRemoving] = useState<SlotItem | null>(null);
  const [weekly, setWeekly] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const slots = data?.slots ?? [];
  const upcoming = slots.filter((s) => s.display === "upcoming" || s.display === "needs_update").sort((a, b) => a.slotDate.localeCompare(b.slotDate));
  const past = slots.filter((s) => s.display === "played" || s.display === "cancelled");
  const row = (s: SlotItem) => (
    <SlotRow
      key={s.id}
      s={s}
      admin={isAdmin}
      onEdit={() => setEditing(s)}
      onPay={() => setPaying(s)}
      onCancel={() => setCancelling(s)}
      onRemove={() => setRemoving(s)}
    />
  );

  return (
    <div>
      <h1 className="mb-6 text-4xl">Reserved slots</h1>
      {notice && (
        <p role="status" className="mb-4 rounded-md bg-paid-bg px-4 py-3">
          {notice}
        </p>
      )}
      <Section
        title="Coming up"
        action={
          isAdmin && (
            <div className="flex flex-wrap justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setEditing(null)}>
                Book a slot
              </button>
              <button className="btn btn-primary" onClick={() => setWeekly(true)}>
                Book weekly
              </button>
            </div>
          )
        }
      >
        {upcoming.length === 0 ? <Empty>No slots booked ahead.</Empty> : <ul className="panel">{upcoming.map(row)}</ul>}
      </Section>
      <Section title="Played and cancelled">
        {past.length === 0 ? <Empty>Nothing yet.</Empty> : <ul className="panel">{past.map(row)}</ul>}
      </Section>
      <SlotDialog open={editing !== undefined} editing={editing ?? null} groundFees={data?.groundFees ?? null} onClose={() => setEditing(undefined)} onSaved={reload} />
      <WeeklySlotsDialog
        open={weekly}
        slots={slots}
        groundFees={data?.groundFees ?? null}
        onClose={() => setWeekly(false)}
        onSaved={(message) => {
          setNotice(message);
          void reload();
        }}
      />
      <CancelDialog slot={cancelling} onClose={() => setCancelling(null)} onSaved={reload} />
      <GroundPaymentDialog slot={paying} onClose={() => setPaying(null)} onSaved={reload} />
      <ReasonDialog
        open={!!removing}
        title="Remove this slot?"
        explain="Only for a slot booked by mistake. It stays in the audit log."
        confirmLabel="Remove slot"
        onClose={() => setRemoving(null)}
        onConfirm={async (reason) => {
          if (removing) await del(`/api/slots/${removing.id}`, { reason });
          await reload();
        }}
      />
    </div>
  );
}
