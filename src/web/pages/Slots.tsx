import { useEffect, useState } from "react";
import { Link } from "react-router";
import { formatDate, formatINR, istToday, paiseToInput, parseRupees } from "../../shared/domain";
import { del, errorMessage, post, put, useApi } from "../api";
import { ReasonDialog } from "../components/dialogs";
import { Actions, Empty, ErrorNote, Field, FormError, Loading, Modal, Section, SlotChip, SlotWhen } from "../components/ui";
import { useSession } from "../session";
import type { SlotItem } from "../types";

function SlotDialog({ open, onClose, onSaved, editing }: { open: boolean; onClose: () => void; onSaved: () => void; editing: SlotItem | null }) {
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
    setFee(editing ? paiseToInput(editing.groundFeePaise) : "");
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
        <Field label="Ground fee (₹)" hint={editing?.status === "played" ? "Changing it recalculates what outside teams owe." : undefined}>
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
  const { data, error, loading, reload } = useApi<{ slots: SlotItem[] }>("/api/slots");
  const [editing, setEditing] = useState<SlotItem | null | undefined>(undefined);
  const [cancelling, setCancelling] = useState<SlotItem | null>(null);
  const [paying, setPaying] = useState<SlotItem | null>(null);
  const [removing, setRemoving] = useState<SlotItem | null>(null);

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
      <Section title="Coming up" action={isAdmin && <button className="btn btn-primary" onClick={() => setEditing(null)}>Book a slot</button>}>
        {upcoming.length === 0 ? <Empty>No slots booked ahead.</Empty> : <ul className="panel">{upcoming.map(row)}</ul>}
      </Section>
      <Section title="Played and cancelled">
        {past.length === 0 ? <Empty>Nothing yet.</Empty> : <ul className="panel">{past.map(row)}</ul>}
      </Section>
      <SlotDialog open={editing !== undefined} editing={editing ?? null} onClose={() => setEditing(undefined)} onSaved={reload} />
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
