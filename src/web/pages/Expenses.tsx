import { useEffect, useState } from "react";
import { formatDate, formatINR, formatTime, istToday, paiseToInput, parseRupees } from "../../shared/domain";
import { del, errorMessage, get, post, put, useApi } from "../api";
import { ReasonDialog } from "../components/dialogs";
import { Actions, Empty, ErrorNote, Field, FormError, Loading, Modal, Money, Section } from "../components/ui";
import { useSession } from "../session";
import type { ExpenseItem, SlotItem } from "../types";

function ExpenseDialog({ open, onClose, onSaved, editing }: { open: boolean; onClose: () => void; onSaved: () => void; editing: ExpenseItem | null }) {
  const [category, setCategory] = useState<"ground" | "balls">("balls");
  const [amount, setAmount] = useState("");
  const [spentOn, setSpentOn] = useState(istToday());
  const [slotId, setSlotId] = useState("");
  const [ballCount, setBallCount] = useState("");
  const [note, setNote] = useState("");
  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setCategory(editing?.category ?? "balls");
    setAmount(editing ? paiseToInput(editing.amountPaise) : "");
    setSpentOn(editing?.spentOn ?? istToday());
    setSlotId(editing?.slotId ?? "");
    setBallCount(editing?.ballCount ? String(editing.ballCount) : "");
    setNote(editing?.note ?? "");
    setError(null);
    get<{ slots: SlotItem[] }>("/api/slots")
      .then((r) => setSlots(r.slots.filter((s) => s.status !== "cancelled")))
      .catch(() => setSlots([]));
  }, [open, editing]);

  return (
    <Modal title={editing ? "Edit expense" : "Add expense"} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const amountPaise = parseRupees(amount);
          if (!amountPaise) return setError("Enter the amount spent.");
          const body = {
            category,
            amountPaise,
            spentOn,
            slotId: category === "ground" ? slotId || null : null,
            ballCount: category === "balls" && ballCount ? Number(ballCount) : null,
            note: note || null,
          };
          try {
            if (editing) await put(`/api/expenses/${editing.id}`, { ...body, version: editing.version });
            else await post("/api/expenses", body);
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        <Field label="What for">
          {(id) => (
            <select id={id} className="input" value={category} onChange={(e) => setCategory(e.target.value as "ground" | "balls")}>
              <option value="balls">Balls</option>
              <option value="ground">Ground fee</option>
            </select>
          )}
        </Field>
        {category === "ground" && (
          <Field label="Game it pays for">
            {(id) => (
              <select id={id} className="input" value={slotId} onChange={(e) => setSlotId(e.target.value)} required>
                <option value="">Pick the slot</option>
                {slots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatDate(s.slotDate)}, {formatTime(s.startTime)} · fee {formatINR(s.groundFeePaise)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        {category === "balls" && (
          <Field label="How many balls (optional)">
            {(id) => <input id={id} className="input num" inputMode="numeric" value={ballCount} onChange={(e) => setBallCount(e.target.value.replace(/\D/g, ""))} />}
          </Field>
        )}
        <Field label="Amount (₹)">{(id) => <input id={id} className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required />}</Field>
        <Field label="Date">{(id) => <input id={id} type="date" className="input" value={spentOn} max={istToday()} onChange={(e) => setSpentOn(e.target.value)} required />}</Field>
        <Field label="Note (optional)">{(id) => <input id={id} className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />}</Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {editing ? "Save expense" : "Add expense"}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

export function ExpensesPage() {
  const { isAdmin } = useSession();
  const { data, error, loading, reload } = useApi<{ expenses: ExpenseItem[] }>("/api/expenses");
  const [editing, setEditing] = useState<ExpenseItem | null | undefined>(undefined);
  const [voiding, setVoiding] = useState<ExpenseItem | null>(null);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  const all = data?.expenses ?? [];
  const total = (cat: "ground" | "balls") => all.filter((e) => e.category === cat).reduce((s, e) => s + e.amountPaise, 0);

  const list = (items: ExpenseItem[]) =>
    items.length === 0 ? (
      <Empty>None yet.</Empty>
    ) : (
      <ul className="panel">
        {items.map((e) => (
          <li key={e.id} className="list-row flex-wrap">
            <div className="min-w-0 flex-1">
              <p>
                {e.category === "ground"
                  ? `Game on ${e.slotDate ? formatDate(e.slotDate, false) : "—"}`
                  : e.ballCount
                    ? `${e.ballCount} ball${e.ballCount > 1 ? "s" : ""}`
                    : "Balls"}
              </p>
              <p className="text-sm text-muted">
                Paid {formatDate(e.spentOn)}
                {e.movedToDate ? ` · moved to ${formatDate(e.movedToDate, false)}` : ""}
                {e.note ? ` · ${e.note}` : ""}
              </p>
            </div>
            <Money paise={e.amountPaise} className="font-semibold" />
            {isAdmin && (
              <div className="flex gap-1">
                <button className="btn btn-secondary btn-small" onClick={() => setEditing(e)}>
                  Edit
                </button>
                <button className="btn btn-secondary btn-small" onClick={() => setVoiding(e)}>
                  Void
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    );

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-4xl">Expenses</h1>
        {isAdmin && (
          <button className="btn btn-primary" onClick={() => setEditing(null)}>
            Add expense
          </button>
        )}
      </div>
      <Section title={`Ground payments · ${formatINR(total("ground"))}`}>{list(all.filter((e) => e.category === "ground"))}</Section>
      <Section title={`Balls · ${formatINR(total("balls"))}`}>{list(all.filter((e) => e.category === "balls"))}</Section>
      <ExpenseDialog open={editing !== undefined} editing={editing ?? null} onClose={() => setEditing(undefined)} onSaved={reload} />
      <ReasonDialog
        open={!!voiding}
        title="Void this expense?"
        explain="It stops counting against the fund but stays in the audit log."
        confirmLabel="Void expense"
        onClose={() => setVoiding(null)}
        onConfirm={async (reason) => {
          if (voiding) await del(`/api/expenses/${voiding.id}`, { reason });
          await reload();
        }}
      />
    </div>
  );
}
