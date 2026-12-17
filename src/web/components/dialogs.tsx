import { useEffect, useRef, useState } from "react";
import {
  formatDate,
  formatINR,
  istToday,
  paiseToInput,
  parseRupees,
  UPI_REF_PATTERN,
  type PayerType,
} from "../../shared/domain";
import { del, errorMessage, get, post, put, useApi } from "../api";
import { useSession } from "../session";
import type { LedgerResponse, PayInfo } from "../types";
import { QrCode, qrToPngBlob } from "./QrCode";
import { Actions, BalanceChip, ErrorNote, Field, FormError, Loading, Modal, Money } from "./ui";

// ---------------------------------------------------------------------------
// Ask for a reason before voiding something
// ---------------------------------------------------------------------------

export function ReasonDialog({
  open,
  title,
  explain,
  confirmLabel,
  onClose,
  onConfirm,
}: {
  open: boolean;
  title: string;
  explain: string;
  confirmLabel: string;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason("");
      setError(null);
    }
  }, [open]);
  return (
    <Modal title={title} open={open} onClose={onClose}>
      <p className="mb-4 text-muted">{explain}</p>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (reason.trim().length < 3) return setError("Write a short reason (at least 3 letters).");
          setBusy(true);
          try {
            await onConfirm(reason.trim());
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Reason (kept in the audit log)">
          {(id) => <input id={id} className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />}
        </Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Keep it
          </button>
          <button type="submit" className="btn btn-danger" disabled={busy}>
            {confirmLabel}
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Admin: record money received
// ---------------------------------------------------------------------------

export function RecordPaymentDialog({
  open,
  onClose,
  onSaved,
  payerType,
  payerId,
  payerName,
  suggestedPaise,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  payerType: PayerType;
  payerId: string;
  payerName: string;
  suggestedPaise: number;
}) {
  const [amount, setAmount] = useState("");
  const [paidOn, setPaidOn] = useState(istToday());
  const [mode, setMode] = useState<"upi" | "cash" | "bank">("upi");
  const [upiRef, setUpiRef] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setAmount(suggestedPaise > 0 ? paiseToInput(suggestedPaise) : "");
      setPaidOn(istToday());
      setMode("upi");
      setUpiRef("");
      setNote("");
      setError(null);
    }
  }, [open, suggestedPaise]);

  return (
    <Modal title={`Record payment: ${payerName}`} open={open} onClose={onClose}>
      <FormError message={error} />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const amountPaise = parseRupees(amount);
          if (!amountPaise) return setError("Enter the amount received, e.g. 1500.");
          if (upiRef && !UPI_REF_PATTERN.test(upiRef.trim())) return setError("The UPI reference is 12 digits.");
          setBusy(true);
          try {
            await post("/api/payments", {
              payerType,
              payerId,
              amountPaise,
              paidOn,
              mode,
              upiRef: mode === "upi" && upiRef.trim() ? upiRef.trim() : null,
              note: note.trim() || null,
            });
            onSaved();
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Amount received (₹)">
          {(id) => <input id={id} className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}
        </Field>
        <Field label="Date received">
          {(id) => <input id={id} type="date" className="input" value={paidOn} max={istToday()} onChange={(e) => setPaidOn(e.target.value)} />}
        </Field>
        <Field label="Paid by">
          {(id) => (
            <select id={id} className="input" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
              <option value="upi">UPI</option>
              <option value="cash">Cash</option>
              <option value="bank">Bank transfer</option>
            </select>
          )}
        </Field>
        {mode === "upi" && (
          <Field label="UPI reference (optional)" hint="12 digits, shown in the payer's UPI app.">
            {(id) => <input id={id} className="input num" inputMode="numeric" maxLength={12} value={upiRef} onChange={(e) => setUpiRef(e.target.value.replace(/\D/g, ""))} />}
          </Field>
        )}
        <Field label="Note (optional)">
          {(id) => <input id={id} className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <Actions>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Record payment
          </button>
        </Actions>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// UPI QR: pay what's due
// ---------------------------------------------------------------------------

export function PayDialog({
  open,
  onClose,
  payerType,
  payerId,
  onClaimed,
}: {
  open: boolean;
  onClose: () => void;
  payerType: PayerType;
  payerId: string;
  onClaimed?: () => void;
}) {
  const { user } = useSession();
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  const [claimRef, setClaimRef] = useState("");
  const [claimAmount, setClaimAmount] = useState("");
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState(false);
  const [busy, setBusy] = useState(false);
  const qrRef = useRef<SVGSVGElement>(null);
  const isSelf = payerType === "subscriber" && payerId === user?.subscriberId;

  useEffect(() => {
    if (!open) return;
    setInfo(null);
    setError(null);
    setPlain(false);
    setClaimed(false);
    setClaimRef("");
    setClaimError(null);
    get<PayInfo>(`/api/pay/${payerType}/${payerId}`)
      .then((p) => {
        setInfo(p);
        setClaimAmount(p.amountPaise > 0 ? paiseToInput(p.amountPaise) : "");
        if (p.amountPaise === 0) setPlain(true);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [open, payerType, payerId]);

  async function share() {
    if (!qrRef.current || !info) return;
    try {
      const blob = await qrToPngBlob(qrRef.current);
      const file = new File([blob], `pay-${info.payerName.replace(/[^a-z0-9]+/gi, "-")}.png`, { type: "image/png" });
      const text = `${info.payerName}: please pay ${info.amountPaise > 0 && !plain ? formatINR(info.amountPaise) : "your dues"} to ${info.payeeName} (${info.upiId}).`;
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], text });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError(errorMessage(e));
    }
  }

  const uri = info ? (plain ? info.uriWithoutAmount : info.uri) : "";

  return (
    <Modal title={isSelf ? "Pay your dues" : `Collect from ${info?.payerName ?? "…"}`} open={open} onClose={onClose}>
      {error && <ErrorNote message={error} />}
      {!info && !error && <Loading />}
      {info && (
        <div>
          <p className="text-muted">
            {info.amountPaise > 0 ? "Amount due" : "Nothing due right now"}
          </p>
          <p className="font-display text-5xl font-semibold num">{formatINR(info.amountPaise)}</p>

          <div className="my-4 flex justify-center rounded-lg border border-line bg-white p-3">
            <QrCode ref={qrRef} value={uri} label={`UPI QR code to pay ${info.payeeName}`} />
          </div>
          <p className="text-center text-sm">
            Pays to <strong>{info.payeeName}</strong> · <span className="num">{info.upiId}</span>
          </p>
          <p className="mt-1 text-center text-sm text-muted">Check this name in your UPI app before entering your PIN.</p>

          <div className="mt-4 flex flex-col gap-2">
            <a className="btn btn-primary" href={uri}>
              Open UPI app
            </a>
            {info.amountPaise > 0 && (
              <button className="btn btn-secondary" onClick={() => setPlain((p) => !p)}>
                {plain ? "Show QR with the amount" : "App won't accept the amount? Show QR without it"}
              </button>
            )}
            {!isSelf && (
              <button className="btn btn-secondary" onClick={share}>
                Share QR image
              </button>
            )}
          </div>

          {isSelf && (
            <div className="mt-6 border-t border-line pt-4">
              <h3 className="text-xl">After paying</h3>
              {claimed ? (
                <p className="mt-2 text-paid">Thanks. An admin will confirm it against the bank app, then your balance updates.</p>
              ) : (
                <form
                  className="mt-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const amountPaise = parseRupees(claimAmount);
                    if (!amountPaise) return setClaimError("Enter the amount you paid.");
                    if (!UPI_REF_PATTERN.test(claimRef)) return setClaimError("Enter the 12-digit UPI reference from your UPI app.");
                    setBusy(true);
                    try {
                      await post("/api/payments/claim", { amountPaise, upiRef: claimRef });
                      setClaimed(true);
                      onClaimed?.();
                    } catch (err) {
                      setClaimError(errorMessage(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <FormError message={claimError} />
                  <Field label="Amount paid (₹)">
                    {(id) => <input id={id} className="input num" inputMode="decimal" value={claimAmount} onChange={(e) => setClaimAmount(e.target.value)} />}
                  </Field>
                  <Field label="UPI reference" hint="12 digits, on the payment receipt in your UPI app.">
                    {(id) => (
                      <input
                        id={id}
                        className="input num"
                        inputMode="numeric"
                        maxLength={12}
                        value={claimRef}
                        onChange={(e) => setClaimRef(e.target.value.replace(/\D/g, ""))}
                      />
                    )}
                  </Field>
                  <button type="submit" className="btn btn-primary w-full" disabled={busy}>
                    I've paid
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// One payer's history
// ---------------------------------------------------------------------------

const KIND_LABEL: Record<string, string> = {
  quarter_fee: "Quarterly fee",
  ground_share: "Ground share",
  match_fee: "Match fee",
  opening: "Opening balance",
  adjustment: "Adjustment",
};

export function LedgerDialog({
  open,
  onClose,
  payerType,
  payerId,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  payerType: PayerType;
  payerId: string;
  onChanged: () => void;
}) {
  const { isAdmin } = useSession();
  const { data, error, loading, reload } = useApi<LedgerResponse>(open ? `/api/ledger/${payerType}/${payerId}` : null);
  // A ₹0 subscription (a quarter with no slots to share) owes nothing; leave it off the statement.
  const charges = (data?.charges ?? []).filter((ch) => !(ch.kind === "quarter_fee" && ch.amountPaise === 0 && !ch.voidedAt));
  const [voiding, setVoiding] = useState<{ kind: "payment" | "charge"; id: string } | null>(null);
  const [adjusting, setAdjusting] = useState<{ id: string; version: number; amount: string; reason: string } | null>(null);
  const [adjustError, setAdjustError] = useState<string | null>(null);

  const changed = () => {
    void reload();
    onChanged();
  };

  return (
    <Modal title={data?.name ?? "History"} open={open} onClose={onClose} wide>
      {error && <ErrorNote message={error} onRetry={reload} />}
      {loading && !data && <Loading />}
      {data && (
        <div>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <span className="font-display text-4xl font-semibold num">{formatINR(Math.max(data.balance.balancePaise, 0))}</span>
            <BalanceChip status={data.balance.balanceStatus} />
            {data.balance.balancePaise < 0 && (
              <span className="text-sm text-paid">{formatINR(-data.balance.balancePaise)} paid in advance</span>
            )}
          </div>

          <h3 className="mb-2 text-xl">Owed</h3>
          {charges.length === 0 && <p className="text-muted">Nothing charged yet.</p>}
          <ul className="panel mb-6">
            {charges.map((ch) => (
              <li key={ch.id} className={`list-row ${ch.voidedAt ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className={ch.voidedAt ? "line-through" : ""}>
                    {KIND_LABEL[ch.kind] ?? ch.kind}
                    {ch.quarterLabel ? ` · ${ch.quarterLabel}` : ""}
                  </p>
                  <p className="text-sm text-muted">
                    {formatDate(ch.chargeDate)}
                    {ch.note ? ` · ${ch.note}` : ""}
                    {ch.voidedAt ? ` · voided: ${ch.voidReason ?? ""}` : ""}
                  </p>
                </div>
                <Money paise={ch.amountPaise} className="font-semibold" />
                {isAdmin && !ch.voidedAt && ["quarter_fee", "opening", "adjustment"].includes(ch.kind) && (
                  <div className="flex gap-1">
                    <button
                      className="btn btn-secondary btn-small"
                      onClick={() => {
                        setAdjustError(null);
                        setAdjusting({ id: ch.id, version: ch.version, amount: paiseToInput(ch.amountPaise), reason: "" });
                      }}
                    >
                      Adjust
                    </button>
                    <button className="btn btn-danger btn-small" onClick={() => setVoiding({ kind: "charge", id: ch.id })}>
                      Void
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>

          {adjusting && (
            <form
              className="panel mb-6 p-4"
              onSubmit={async (e) => {
                e.preventDefault();
                const amountPaise = parseRupees(adjusting.amount);
                if (amountPaise === null) return setAdjustError("Enter an amount.");
                if (adjusting.reason.trim().length < 3) return setAdjustError("Say why it changes.");
                try {
                  await put(`/api/charges/${adjusting.id}`, { amountPaise, reason: adjusting.reason.trim(), version: adjusting.version });
                  setAdjusting(null);
                  changed();
                } catch (err) {
                  setAdjustError(errorMessage(err));
                }
              }}
            >
              <h3 className="mb-2 text-xl">Adjust charge</h3>
              <FormError message={adjustError} />
              <Field label="New amount (₹)">
                {(id) => <input id={id} className="input num" value={adjusting.amount} onChange={(e) => setAdjusting({ ...adjusting, amount: e.target.value })} />}
              </Field>
              <Field label="Reason">
                {(id) => <input id={id} className="input" value={adjusting.reason} onChange={(e) => setAdjusting({ ...adjusting, reason: e.target.value })} />}
              </Field>
              <Actions>
                <button type="button" className="btn btn-secondary" onClick={() => setAdjusting(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save amount
                </button>
              </Actions>
            </form>
          )}

          <h3 className="mb-2 text-xl">Paid</h3>
          {data.payments.length === 0 && <p className="text-muted">No payments yet.</p>}
          <ul className="panel">
            {data.payments.map((p) => (
              <li key={p.id} className={`list-row ${p.voidedAt || p.status === "rejected" ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p>
                    {formatDate(p.paidOn)} · {p.mode.toUpperCase() === "UPI" ? "UPI" : p.mode === "cash" ? "Cash" : "Bank"}
                    {p.status === "claimed" && <span className="ml-2 text-sm text-partial">waiting for an admin</span>}
                    {p.status === "rejected" && <span className="ml-2 text-sm text-unpaid">rejected</span>}
                  </p>
                  <p className="text-sm text-muted">
                    {p.upiRef ? `Ref ${p.upiRef}` : ""}
                    {p.note ? ` ${p.note}` : ""}
                    {p.voidedAt ? ` · voided: ${p.voidReason ?? ""}` : ""}
                  </p>
                </div>
                <Money paise={p.amountPaise} className="font-semibold" />
                {isAdmin && !p.voidedAt && p.status === "confirmed" && (
                  <button className="btn btn-danger btn-small" onClick={() => setVoiding({ kind: "payment", id: p.id })}>
                    Void
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ReasonDialog
        open={!!voiding}
        title={voiding?.kind === "payment" ? "Void this payment?" : "Void this charge?"}
        explain="It stops counting in balances and the fund, but stays in the history and the audit log."
        confirmLabel="Void"
        onClose={() => setVoiding(null)}
        onConfirm={async (reason) => {
          if (!voiding) return;
          await del(`/api/${voiding.kind === "payment" ? "payments" : "charges"}/${voiding.id}`, { reason });
          changed();
        }}
      />
    </Modal>
  );
}
