import { useEffect, useId, useRef, type ReactNode } from "react";
import { formatDate, formatINR, formatTime, type BalanceStatus, type QuarterFeeStatus } from "../../shared/domain";

export function Money({ paise, className = "" }: { paise: number; className?: string }) {
  return <span className={`num font-display text-[19px] font-semibold ${className}`}>{formatINR(paise)}</span>;
}

const BALANCE_STYLE: Record<BalanceStatus, { label: string; cls: string }> = {
  none: { label: "No dues yet", cls: "bg-cancelled-bg text-cancelled" },
  paid: { label: "Paid", cls: "bg-paid-bg text-paid" },
  partial: { label: "Part paid", cls: "bg-partial-bg text-partial" },
  unpaid: { label: "Not paid", cls: "bg-unpaid-bg text-unpaid" },
};

/** Green / orange / red chip that also says it in words. */
export function BalanceChip({ status }: { status: BalanceStatus }) {
  const s = BALANCE_STYLE[status];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.cls}`}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {s.label}
    </span>
  );
}

const QUARTER_STYLE: Record<QuarterFeeStatus, { label: string; cls: string }> = {
  paid: { label: "paid", cls: "bg-paid-bg text-paid" },
  partial: { label: "part paid", cls: "bg-partial-bg text-partial" },
  unpaid: { label: "not paid", cls: "bg-unpaid-bg text-unpaid" },
  not_charged: { label: "not charged", cls: "bg-cancelled-bg text-cancelled" },
};

/** "Oct–Dec paid": whether this quarter's subscription is paid, in colour and words. */
export function QuarterChip({ status, quarterLabel }: { status: QuarterFeeStatus; quarterLabel: string }) {
  const s = QUARTER_STYLE[status];
  const months = quarterLabel.split(" ")[0];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.cls}`}>
      <span aria-hidden className="size-2 rounded-full bg-current" />
      {months} {s.label}
    </span>
  );
}

const SLOT_STYLE = {
  played: { label: "Played", cls: "bg-paid-bg text-paid" },
  upcoming: { label: "Upcoming", cls: "bg-partial-bg text-partial" },
  needs_update: { label: "Needs update", cls: "bg-partial-bg text-partial" },
  cancelled: { label: "Cancelled", cls: "bg-cancelled-bg text-cancelled" },
} as const;

export function SlotChip({ display }: { display: keyof typeof SLOT_STYLE }) {
  const s = SLOT_STYLE[display];
  return <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.cls}`}>{s.label}</span>;
}

export function SlotWhen({ date, start, end }: { date: string; start: string; end?: string | null }) {
  return (
    <span>
      {formatDate(date, false)}, {formatTime(start)}
      {end ? `–${formatTime(end)}` : ""}
    </span>
  );
}

export function Section({
  title,
  action,
  children,
  id,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section aria-labelledby={id} className="mt-8 first:mt-0">
      <div className="mb-3 flex items-end justify-between gap-3">
        <h2 id={id} className="text-2xl">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="panel px-4 py-6 text-muted">{children}</p>;
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-md border border-unpaid/30 bg-unpaid-bg px-4 py-3 text-unpaid">
      <p>{message}</p>
      {onRetry && (
        <button className="mt-2 font-semibold underline" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <p className="py-10 text-center text-muted" role="status">
      {label}…
    </p>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="mb-4">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children(id)}
      {hint && <p className="mt-1 text-sm text-muted">{hint}</p>}
    </div>
  );
}

/** Accessible modal built on <dialog>: Esc closes it, focus stays inside. */
export function Modal({
  title,
  open,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className={`m-auto w-[calc(100%-1.5rem)] ${wide ? "max-w-2xl" : "max-w-md"} rounded-xl border border-line bg-white p-0 text-ink shadow-2xl backdrop:bg-board/60`}
    >
      {open && (
        <div className="max-h-[85vh] overflow-y-auto">
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white px-5 py-3">
            <h2 className="text-2xl">{title}</h2>
            <button onClick={onClose} className="btn btn-secondary btn-small" aria-label="Close">
              Close
            </button>
          </div>
          <div className="px-5 py-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="mb-4 rounded-md bg-unpaid-bg px-3 py-2 text-sm text-unpaid">
      {message}
    </p>
  );
}

export function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-2 flex flex-wrap justify-end gap-2">{children}</div>;
}
