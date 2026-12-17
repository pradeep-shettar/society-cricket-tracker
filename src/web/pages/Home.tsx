import { useState } from "react";
import { Link } from "react-router";
import { formatDate, formatINR, formatTime } from "../../shared/domain";
import { useApi } from "../api";
import { LedgerDialog, PayDialog } from "../components/dialogs";
import { PickMyName } from "../components/MyName";
import { BalanceChip, Empty, ErrorNote, Loading, Money, Section, SlotChip, SlotWhen } from "../components/ui";
import { useSession } from "../session";
import type { Dashboard } from "../types";

function Plate({ label, paise, negative = false }: { label: string; paise: number; negative?: boolean }) {
  return (
    <div className="rounded-md border border-white/10 bg-black/20 px-3 py-2">
      <p className="text-sm text-white/70">{label}</p>
      <p className="font-display text-2xl font-semibold num text-white">
        {negative && paise > 0 ? "−" : ""}
        {formatINR(paise)}
      </p>
    </div>
  );
}

/** The club fund, laid out like a manual scoreboard. */
function Scoreboard({ fund, subscription }: { fund: Dashboard["fund"]; subscription: Dashboard["subscription"] }) {
  return (
    <div className="rounded-xl bg-board p-4 text-white shadow-[inset_0_0_0_6px_#27493a]">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <p className="font-display text-2xl font-semibold">Club fund</p>
        {fund.openingDate && <p className="text-sm text-white/60">since {formatDate(fund.openingDate)}</p>}
      </div>
      <p
        className={`mt-2 inline-block rounded-md bg-black/30 px-4 py-1 font-display text-6xl font-bold num ${
          fund.balancePaise < 0 ? "text-[#ffb4a8]" : "text-white"
        }`}
      >
        {formatINR(fund.balancePaise)}
      </p>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Plate label="Opening balance" paise={fund.openingPaise} />
        <Plate label="From subscribers" paise={fund.fromSubscribersPaise} />
        <Plate label="From outside teams" paise={fund.fromOutsideTeamsPaise} />
        <Plate label="From unsubscribed players" paise={fund.fromUnsubscribedPlayersPaise} />
        <Plate label="Ground fees paid" paise={fund.groundPaise} negative />
        <Plate label="Balls bought" paise={fund.ballsPaise} negative />
      </div>
      {fund.toCollectPaise > 0 && (
        <p className="mt-3 text-white/80">
          Still to collect: <strong className="num">{formatINR(fund.toCollectPaise)}</strong>
        </p>
      )}
      {subscription.mode === "ground_share" && subscription.roundingExtraPaise > 0 && subscription.feePaise !== null && (
        <p className="mt-1 text-sm text-white/70">
          {subscription.shortLabel} shares are rounded up to {formatINR(subscription.feePaise)}, so they bring in{" "}
          <span className="num">{formatINR(subscription.roundingExtraPaise)}</span> more than the{" "}
          <span className="num">{formatINR(subscription.totalPaise)}</span> ground cost. The extra goes into the club fund.
        </p>
      )}
    </div>
  );
}

export function HomePage() {
  const { isAdmin, user } = useSession();
  const { data, error, loading, reload } = useApi<Dashboard>("/api/dashboard");
  const [ledgerFor, setLedgerFor] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);

  if (error) return <ErrorNote message={error} onRetry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;

  const me = data.subscribers.find((s) => s.isMe);
  const upcoming = data.slots.filter((s) => s.display === "upcoming").sort((a, b) => a.slotDate.localeCompare(b.slotDate));
  const past = data.slots.filter((s) => s.display !== "upcoming");
  const next = upcoming[0];

  return (
    <div>
      {isAdmin && data.pending && (data.pending.joinRequests > 0 || data.pending.paymentClaims > 0) && (
        <Link to="/people" className="mb-6 block rounded-lg border border-partial/40 bg-partial-bg px-4 py-3 text-partial">
          <strong>Waiting for you:</strong>{" "}
          {[
            data.pending.joinRequests > 0 && `${data.pending.joinRequests} join request${data.pending.joinRequests > 1 ? "s" : ""}`,
            data.pending.paymentClaims > 0 && `${data.pending.paymentClaims} payment${data.pending.paymentClaims > 1 ? "s" : ""} to confirm`,
          ]
            .filter(Boolean)
            .join(" and ")}
        </Link>
      )}

      {isAdmin && !user?.subscriberId && <PickMyName onLinked={reload} />}

      {me && (
        <div className="panel mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="text-muted">Your dues</p>
            <p className="flex items-center gap-3">
              <span className="font-display text-4xl font-semibold num">{formatINR(Math.max(me.balancePaise, 0))}</span>
              <BalanceChip status={me.balanceStatus} />
            </p>
          </div>
          {me.balancePaise > 0 && data.upiConfigured && (
            <button className="btn btn-primary" onClick={() => setPayOpen(true)}>
              Pay by UPI
            </button>
          )}
        </div>
      )}

      {next && (
        <p className="mb-6 rounded-lg bg-white px-4 py-3 border-l-4 border-partial">
          <span className="text-muted">Next game: </span>
          <strong>
            {formatDate(next.slotDate)}, {formatTime(next.startTime)}
          </strong>
          {next.ground ? ` at ${next.ground}` : ""}
        </p>
      )}

      <Section title="Subscribed players" id="players">
        {data.subscribers.length === 0 ? (
          <Empty>No subscribers yet. {isAdmin ? "Add them on the People page." : ""}</Empty>
        ) : (
          <ul className="panel">
            {data.subscribers.map((s) => (
              <li key={s.id} className="border-t border-line first:border-t-0">
                <button
                  className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-pavilion ${s.isMe ? "bg-paid-bg/40" : ""}`}
                  onClick={() => setLedgerFor(s.id)}
                >
                  <span className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="truncate text-[17px]">{s.name}</span>
                    {s.isMe && <span className="shrink-0 text-sm text-muted">you</span>}
                    {s.status === "left" && <span className="shrink-0 text-sm text-muted">left</span>}
                  </span>
                  <Money paise={Math.max(s.balancePaise, 0)} className="font-semibold" />
                  <BalanceChip status={s.balanceStatus} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Fund" id="fund">
        <Scoreboard fund={data.fund} subscription={data.subscription} />
      </Section>

      <Section title="Reserved slots" id="slots" action={<Link to="/slots" className="font-semibold text-outfield underline">All slots</Link>}>
        {data.slots.length === 0 ? (
          <Empty>No slots booked yet.</Empty>
        ) : (
          <ul className="panel">
            {[...upcoming, ...past.slice(0, 10)].map((s) => (
              <li key={s.id} className="list-row">
                <div className="min-w-0 flex-1">
                  <p className={s.display === "cancelled" ? "line-through text-muted" : ""}>
                    <SlotWhen date={s.slotDate} start={s.startTime} end={s.endTime} />
                  </p>
                  <p className="text-sm text-muted">
                    {s.ground ?? ""}
                    {s.display === "cancelled" && s.movedToDate ? ` Moved to ${formatDate(s.movedToDate, false)}` : ""}
                  </p>
                </div>
                <SlotChip display={s.display} />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Expenses" id="expenses" action={<Link to="/expenses" className="font-semibold text-outfield underline">All expenses</Link>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xl">Ground payments</h3>
            {data.expenses.ground.length === 0 ? (
              <Empty>None yet.</Empty>
            ) : (
              <ul className="panel">
                {data.expenses.ground.slice(0, 8).map((e) => (
                  <li key={e.id} className="list-row">
                    <div className="min-w-0 flex-1">
                      <p>Game on {e.slotDate ? formatDate(e.slotDate, false) : "—"}</p>
                      <p className="text-sm text-muted">
                        Paid {formatDate(e.spentOn, false)}
                        {e.movedToDate ? ` · moved to ${formatDate(e.movedToDate, false)}` : ""}
                      </p>
                    </div>
                    <Money paise={e.amountPaise} className="font-semibold" />
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-xl">Balls</h3>
            {data.expenses.balls.length === 0 ? (
              <Empty>None yet.</Empty>
            ) : (
              <ul className="panel">
                {data.expenses.balls.slice(0, 8).map((e) => (
                  <li key={e.id} className="list-row">
                    <div className="min-w-0 flex-1">
                      <p>{e.ballCount ? `${e.ballCount} ball${e.ballCount > 1 ? "s" : ""}` : "Balls"}</p>
                      <p className="text-sm text-muted">{formatDate(e.spentOn, false)}</p>
                    </div>
                    <Money paise={e.amountPaise} className="font-semibold" />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Section>

      {ledgerFor && (
        <LedgerDialog open payerType="subscriber" payerId={ledgerFor} onClose={() => setLedgerFor(null)} onChanged={reload} />
      )}
      {me && <PayDialog open={payOpen} onClose={() => setPayOpen(false)} payerType="subscriber" payerId={me.id} onClaimed={reload} />}
    </div>
  );
}
