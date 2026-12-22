import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { formatDate, formatINR, istToday, paiseToInput, parseRupees, QUARTER_CYCLES, type PayerType, type SubscriptionMode } from "../../shared/domain";
import { errorMessage, get, post, put, useApi } from "../api";
import { ErrorNote, Field, FormError, Loading, Section } from "../components/ui";
import { useSession } from "../session";
import type { Settings } from "../types";

/** A small form card with its own busy/error/saved state. */
/** Offers to bring booked slots at another fee up to date with the usual ground fee. */
function MoveSlotFees({
  mismatch,
  toPaise,
  onMoved,
}: {
  mismatch: { feePaise: number; count: number; firstDate: string };
  toPaise: number;
  onMoved: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const slots = `${mismatch.count} booked slot${mismatch.count === 1 ? "" : "s"}`;
  return (
    <div className="mb-4 rounded-lg border border-line p-3">
      <p>
        {slots} from {formatDate(mismatch.firstDate)} on {mismatch.count === 1 ? "is" : "are"} at{" "}
        <span className="num">{formatINR(mismatch.feePaise)}</span>, not <span className="num">{formatINR(toPaise)}</span>.
      </p>
      <FormError message={failure} />
      <button
        type="button"
        className="btn btn-secondary btn-small mt-2"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setFailure(null);
          try {
            await post("/api/settings/ground-fees/apply", { fromPaise: mismatch.feePaise });
            await onMoved();
          } catch (e) {
            setFailure(errorMessage(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        Move {mismatch.count === 1 ? "it" : "them"} to {formatINR(toPaise)}
      </button>
    </div>
  );
}

function Card({
  title,
  description,
  children,
  onSubmit,
  submitLabel,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  onSubmit?: () => Promise<string | void>;
  submitLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSubmit) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone((await onSubmit()) || "Saved.");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="panel mb-4 p-4">
      <h3 className="text-xl">{title}</h3>
      {description && <div className="mb-3 mt-1 text-muted">{description}</div>}
      <FormError message={error} />
      {children}
      {onSubmit && (
        <div className="flex items-center justify-end gap-3">
          {done && (
            <p role="status" className="text-paid">
              {done}
            </p>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {submitLabel ?? "Save"}
          </button>
        </div>
      )}
    </form>
  );
}

function OpeningDues() {
  const [payerType, setPayerType] = useState<PayerType>("subscriber");
  const [options, setOptions] = useState<{ id: string; name: string }[]>([]);
  const [payerId, setPayerId] = useState("");
  const [amount, setAmount] = useState("");
  useEffect(() => {
    const path = payerType === "subscriber" ? "/api/subscribers" : payerType === "outside_team" ? "/api/outside-teams" : "/api/unsubscribed-players";
    get<{ subscribers?: { id: string; name: string }[]; teams?: { id: string; name: string }[]; players?: { id: string; name: string }[] }>(path)
      .then((r) => setOptions(r.subscribers ?? r.teams ?? r.players ?? []))
      .catch(() => setOptions([]));
    setPayerId("");
  }, [payerType]);
  return (
    <Card
      title="Opening dues"
      description="What someone already owed before you started using the app. One entry per person or team."
      submitLabel="Add opening due"
      onSubmit={async () => {
        const amountPaise = parseRupees(amount);
        if (!payerId) throw new Error("Pick who owes it.");
        if (!amountPaise) throw new Error("Enter the amount owed.");
        await post("/api/charges", { payerType, payerId, kind: "opening", amountPaise });
        setAmount("");
        return "Added.";
      }}
    >
      <div className="grid gap-x-3 sm:grid-cols-2">
        <Field label="Who">
          {(id) => (
            <select id={id} className="input" value={payerType} onChange={(e) => setPayerType(e.target.value as PayerType)}>
              <option value="subscriber">Subscriber</option>
              <option value="outside_team">Outside team</option>
              <option value="unsubscribed_player">Unsubscribed player</option>
            </select>
          )}
        </Field>
        <Field label="Name">
          {(id) => (
            <select id={id} className="input" value={payerId} onChange={(e) => setPayerId(e.target.value)}>
              <option value="">Pick a name</option>
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="Amount owed (₹)">{(id) => <input id={id} className="input num" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />}</Field>
    </Card>
  );
}

export function SettingsPage() {
  const { isAdmin, isOwner, refresh } = useSession();
  const { data, error, loading, reload } = useApi<Settings>("/api/settings");
  const [clubName, setClubName] = useState("");
  const [teamNames, setTeamNames] = useState<Record<string, string>>({});
  const [feeKind, setFeeKind] = useState<"quarter_fee" | "match_fee">("quarter_fee");
  const [feeAmount, setFeeAmount] = useState("");
  const [feeFrom, setFeeFrom] = useState(istToday());
  const [groundOurs, setGroundOurs] = useState("");
  const [groundOutside, setGroundOutside] = useState("");
  const [mode, setMode] = useState<SubscriptionMode>("fixed");
  const [startMonth, setStartMonth] = useState(1);
  const [upiId, setUpiId] = useState("");
  const [payeeName, setPayeeName] = useState("");
  const [opening, setOpening] = useState("");
  const [openingDate, setOpeningDate] = useState(istToday());
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!data) return;
    setClubName(data.clubName);
    setTeamNames(Object.fromEntries(data.internalTeams.map((t) => [t.id, t.name])));
    setUpiId(data.upi?.upiId ?? "");
    setPayeeName(data.upi?.payeeName ?? "");
    setGroundOurs(data.groundFees.perSlotPaise !== null ? paiseToInput(data.groundFees.perSlotPaise) : "");
    setGroundOutside(data.groundFees.outsideQuotePaise !== null ? paiseToInput(data.groundFees.outsideQuotePaise) : "");
    setMode(data.subscriptionMode);
    setStartMonth(data.quarterStartMonth);
    setOpening(data.fundOpening ? paiseToInput(data.fundOpening.amountPaise) : "");
    setOpeningDate(data.fundOpening?.asOfDate ?? istToday());
  }, [data]);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;

  const joinLink = data.joinCode ? `${window.location.origin}/join?code=${data.joinCode}` : null;
  const quarter = data.subscription.quarter;
  const quarterName = data.subscription.label;

  return (
    <div>
      <h1 className="mb-6 text-4xl">Settings</h1>

      <Section title="Fees">
        <div className="panel mb-4 grid grid-cols-2 gap-3 p-4">
          <div>
            <p className="text-muted">{quarterName} subscription</p>
            <p className="font-display text-3xl font-semibold num">
              {data.subscription.feePaise !== null ? formatINR(data.subscription.feePaise) : "Not set"}
            </p>
            {data.subscriptionMode === "ground_share" && (
              <p className="text-sm text-muted">
                {data.subscription.partCount > 0
                  ? `${data.subscription.slotCount} slots, ${formatINR(data.subscription.totalPaise)}; for the whole quarter (${data.subscription.subscriberCount - data.subscription.partCount} people, ${data.subscription.partCount} more from a later date)`
                  : `${data.subscription.slotCount} slots, ${formatINR(data.subscription.totalPaise)} ÷ ${data.subscription.subscriberCount}`}
              </p>
            )}
          </div>
          <div>
            <p className="text-muted">Match fee per guest</p>
            <p className="font-display text-3xl font-semibold num">{data.matchFeePaise !== null ? formatINR(data.matchFeePaise) : "Not set"}</p>
          </div>
          <div>
            <p className="text-muted">Ground fee per slot</p>
            <p className="font-display text-3xl font-semibold num">
              {data.groundFees.perSlotPaise !== null ? formatINR(data.groundFees.perSlotPaise) : "Not set"}
            </p>
          </div>
          <div>
            <p className="text-muted">Quoted to outside teams</p>
            <p className="font-display text-3xl font-semibold num">
              {data.groundFees.outsideQuotePaise !== null ? formatINR(data.groundFees.outsideQuotePaise) : "Not set"}
            </p>
          </div>
        </div>
        {isAdmin && (
          <Card
            title="Quarters"
            description="Which months each quarter covers. Best set before you start charging: charges already made keep their quarter."
            submitLabel="Save quarters"
            onSubmit={async () => {
              await put("/api/settings/quarters", { startMonth });
              await reload();
              return "Quarters saved.";
            }}
          >
            <fieldset className="mb-4">
              <legend className="sr-only">Quarters</legend>
              {QUARTER_CYCLES.map((cycle) => (
                <label key={cycle.startMonth} className="mb-2 flex items-center gap-3 rounded-md border border-line p-3 has-checked:border-outfield has-checked:bg-paid-bg">
                  <input
                    type="radio"
                    name="quarters"
                    className="size-5 accent-outfield"
                    checked={startMonth === cycle.startMonth}
                    onChange={() => setStartMonth(cycle.startMonth)}
                  />
                  {cycle.label}
                </label>
              ))}
            </fieldset>
          </Card>
        )}
        {isAdmin && (
          <Card
            title="How subscriptions are worked out"
            submitLabel="Save"
            onSubmit={async () => {
              await put("/api/settings/subscription-mode", { mode });
              await reload();
              return mode === "ground_share" ? "Subscriptions now share the quarter's slots." : "Subscriptions now use the fixed quarterly fee.";
            }}
          >
            <fieldset className="mb-4">
              <legend className="sr-only">Subscription</legend>
              {(
                [
                  ["ground_share", "Share the quarter's ground cost", "Every slot booked in the quarter, at its ground fee, split equally among subscribers and rounded up to whole rupees (the few rupees extra go into the club fund). Recalculated whenever a slot or subscriber is added or removed."],
                  ["fixed", "A fixed fee per quarter", "Everyone pays the same set amount each quarter, whatever the bookings."],
                ] as [SubscriptionMode, string, string][]
              ).map(([value, label, hint]) => (
                <label key={value} className="mb-2 flex items-start gap-3 rounded-md border border-line p-3 has-checked:border-outfield has-checked:bg-paid-bg">
                  <input type="radio" name="mode" className="mt-1 size-5 accent-outfield" checked={mode === value} onChange={() => setMode(value)} />
                  <span>
                    <span className="block font-semibold">{label}</span>
                    <span className="block text-sm text-muted">{hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </Card>
        )}
        {isAdmin && (
          <Card
            title="Ground fees"
            description="The first is what the ground charges us per slot: new slots start at it, shared subscriptions add it up, and changing it also moves slots from this quarter on that were at the old fee. The second is what we quote to outside teams: they pay an equal share of it, and the extra goes to the fund."
            submitLabel="Save ground fees"
            onSubmit={async () => {
              const parse = (v: string) => (v.trim() === "" ? null : parseRupees(v));
              const perSlotPaise = parse(groundOurs);
              const outsideQuotePaise = parse(groundOutside);
              if ((groundOurs.trim() && perSlotPaise === null) || (groundOutside.trim() && outsideQuotePaise === null)) {
                throw new Error("Enter the fees in rupees, e.g. 3000.");
              }
              const res = await put<{ movedSlots: number }>("/api/settings/ground-fees", { perSlotPaise, outsideQuotePaise });
              await reload();
              return res.movedSlots > 0
                ? `Ground fees saved. ${res.movedSlots} booked slot${res.movedSlots === 1 ? "" : "s"} moved to ${formatINR(perSlotPaise ?? 0)}, and shares were re-split.`
                : "Ground fees saved.";
            }}
          >
            {data.groundFees.perSlotPaise !== null &&
              data.slotFeesToMove.map((m) => (
                <MoveSlotFees key={m.feePaise} mismatch={m} toPaise={data.groundFees.perSlotPaise!} onMoved={reload} />
              ))}
            <div className="grid gap-x-3 sm:grid-cols-2">
              <Field label="Ground fee per slot (₹)">
                {(id) => <input id={id} className="input num" inputMode="decimal" value={groundOurs} onChange={(e) => setGroundOurs(e.target.value)} />}
              </Field>
              <Field label="Quoted to outside teams (₹)">
                {(id) => <input id={id} className="input num" inputMode="decimal" value={groundOutside} onChange={(e) => setGroundOutside(e.target.value)} />}
              </Field>
            </div>
          </Card>
        )}
        {isAdmin && (
          <Card
            title="Change a fee"
            description="A new fee applies from its start date. Charges already raised keep their amount."
            submitLabel="Save fee"
            onSubmit={async () => {
              const amountPaise = parseRupees(feeAmount);
              if (amountPaise === null) throw new Error("Enter the fee in rupees.");
              await put("/api/settings/fees", { kind: feeKind, amountPaise, effectiveFrom: feeFrom });
              setFeeAmount("");
              await reload();
            }}
          >
            <div className="grid gap-x-3 sm:grid-cols-3">
              <Field label="Fee">
                {(id) => (
                  <select id={id} className="input" value={feeKind} onChange={(e) => setFeeKind(e.target.value as typeof feeKind)}>
                    <option value="quarter_fee">{data.subscriptionMode === "fixed" ? "Quarterly fee" : "Quarterly fee (only used with a fixed fee)"}</option>
                    <option value="match_fee">Match fee per guest</option>
                  </select>
                )}
              </Field>
              <Field label="Amount (₹)">{(id) => <input id={id} className="input num" inputMode="decimal" value={feeAmount} onChange={(e) => setFeeAmount(e.target.value)} />}</Field>
              <Field label="From">{(id) => <input id={id} type="date" className="input" value={feeFrom} onChange={(e) => setFeeFrom(e.target.value)} />}</Field>
            </div>
            {data.feeHistory.length > 0 && (
              <details className="mb-3">
                <summary className="cursor-pointer text-muted">Fee history</summary>
                <ul className="mt-2 text-sm">
                  {data.feeHistory.map((f, i) => (
                    <li key={i}>
                      {f.kind === "quarter_fee" ? "Quarterly fee" : "Match fee"} {formatINR(f.amountPaise)} from {formatDate(f.effectiveFrom)}
                      {f.createdBy ? `, set by ${f.createdBy}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>
        )}
        {isAdmin && (
          <Card
            title={`Quarterly dues for ${quarterName}`}
            description={
              data.subscriptionMode === "ground_share"
                ? "Shares are recalculated by themselves after every change, and each night. Use this to recalculate now."
                : "Raised automatically just after midnight on the first day of each quarter. Use this if you set the fee late. Running it twice never double-charges."
            }
            submitLabel={data.subscriptionMode === "ground_share" ? "Recalculate now" : "Raise dues now"}
            onSubmit={async () => {
              const r = await post<{ created: number; updated?: number }>(`/api/quarters/${quarter}/raise-dues`, {});
              await reload();
              const changed = r.created + (r.updated ?? 0);
              return changed === 0 ? "Everyone's dues for this quarter are already up to date." : `Updated dues for ${changed} subscriber${changed > 1 ? "s" : ""}.`;
            }}
          >
            <span />
          </Card>
        )}
      </Section>

      <Section title="UPI payments">
        {isOwner ? (
          <Card
            title="Club UPI ID"
            description="Every payment QR in the app pays this UPI ID. Only you can change it, and every change is logged."
            submitLabel="Save UPI ID"
            onSubmit={async () => {
              await put("/api/settings/upi", { upiId, payeeName });
              await reload();
            }}
          >
            <Field label="UPI ID" hint="For example yourclub@yourbank">
              {(id) => <input id={id} className="input" value={upiId} onChange={(e) => setUpiId(e.target.value.trim())} autoCapitalize="none" />}
            </Field>
            <Field label="Name shown to payers" hint="Match the name the UPI app displays, so members can check it.">
              {(id) => <input id={id} className="input" value={payeeName} onChange={(e) => setPayeeName(e.target.value)} maxLength={60} />}
            </Field>
          </Card>
        ) : (
          <p className="panel px-4 py-4">
            {data.upi ? (
              <>
                Payments go to <strong>{data.upi.payeeName}</strong> ({data.upi.upiId}).
              </>
            ) : (
              "The owner hasn't set the club's UPI ID yet."
            )}
          </p>
        )}
      </Section>

      {isAdmin && joinLink && (
        <Section title="Join link">
          <div className="panel p-4">
            <p className="text-muted">Post this once in the WhatsApp group. Members sign in with Google, tap their name, and you approve them on the People page.</p>
            <p className="mt-3 break-all rounded-md bg-pavilion px-3 py-2 num">{joinLink}</p>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <button
                className="btn btn-secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(joinLink);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? "Copied" : "Copy link"}
              </button>
              {isOwner && (
                <button
                  className="btn btn-secondary"
                  onClick={async () => {
                    await post("/api/settings/join-code", {});
                    await reload();
                  }}
                >
                  Make a new link
                </button>
              )}
            </div>
            {isOwner && <p className="mt-2 text-sm text-muted">A new link stops the old one from working. People already signed in stay signed in.</p>}
          </div>
        </Section>
      )}

      {isAdmin && (
        <Section title="Starting balances">
          <Card
            title="Fund on day one"
            description="Money already in the fund when you started using the app."
            submitLabel="Save opening balance"
            onSubmit={async () => {
              const amountPaise = parseRupees(opening || "0");
              if (amountPaise === null) throw new Error("Enter the amount in rupees.");
              await put("/api/settings/fund-opening", { amountPaise, asOfDate: openingDate });
              await reload();
            }}
          >
            <div className="grid gap-x-3 sm:grid-cols-2">
              <Field label="Amount (₹)">{(id) => <input id={id} className="input num" inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} />}</Field>
              <Field label="As of">{(id) => <input id={id} type="date" className="input" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} />}</Field>
            </div>
          </Card>
          <OpeningDues />
        </Section>
      )}

      <Section title="Club">
        {isOwner ? (
          <Card
            title="Club name"
            submitLabel="Save name"
            onSubmit={async () => {
              await put("/api/settings/club", { clubName });
              await refresh();
              await reload();
              window.location.reload();
            }}
          >
            <Field label="Name">{(id) => <input id={id} className="input" value={clubName} onChange={(e) => setClubName(e.target.value)} maxLength={60} />}</Field>
          </Card>
        ) : (
          <p className="panel px-4 py-4">{data.clubName}</p>
        )}
        {isAdmin ? (
          <Card
            title="Our team names"
            submitLabel="Save team names"
            onSubmit={async () => {
              for (const t of data.internalTeams) {
                const name = teamNames[t.id]?.trim();
                if (name && name !== t.name) await put(`/api/settings/internal-teams/${t.id}`, { name });
              }
              await reload();
            }}
          >
            {data.internalTeams.map((t) => (
              <Field key={t.id} label={`Team ${data.internalTeams.indexOf(t) + 1}`}>
                {(id) => (
                  <input id={id} className="input" value={teamNames[t.id] ?? ""} onChange={(e) => setTeamNames((n) => ({ ...n, [t.id]: e.target.value }))} maxLength={60} />
                )}
              </Field>
            ))}
          </Card>
        ) : (
          <p className="panel mt-4 px-4 py-4">Our teams: {data.internalTeams.map((t) => t.name).join(" and ")}</p>
        )}
      </Section>
    </div>
  );
}
