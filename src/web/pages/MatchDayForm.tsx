import { useEffect, useMemo, useState } from "react";
import { formatDate, formatINR, formatTime, groundFeeForMatch, groundShare, paiseToInput, parseRupees } from "../../shared/domain";
import { ApiFailure, errorMessage, get, post, put } from "../api";
import { Actions, Field, FormError, Loading, Modal } from "../components/ui";
import type { MatchDayDetail, OutsideTeam, Player, Settings, SlotItem } from "../types";

interface GuestPick {
  playerId: string;
  internalTeamId: string;
}

interface Clash {
  name: string;
  phone: string;
  existing: { id: string; name: string; hasPhone: boolean; phoneLast4: string | null }[];
}

export function MatchDayForm({
  open,
  onClose,
  onSaved,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
  editing?: MatchDayDetail | null;
}) {
  const [slots, setSlots] = useState<SlotItem[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [teams, setTeams] = useState<OutsideTeam[]>([]);
  const [players, setPlayers] = useState<Player[]>([]);
  const [slotId, setSlotId] = useState("");
  const [internal, setInternal] = useState<string[]>([]);
  const [outside, setOutside] = useState<string[]>([]);
  const [guests, setGuests] = useState<GuestPick[]>([]);
  const [notes, setNotes] = useState("");
  /** What the admin typed for the ground fee; null follows the Settings rule. */
  const [feeInput, setFeeInput] = useState<string | null>(null);
  const [newTeam, setNewTeam] = useState("");
  const [guestSearch, setGuestSearch] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [clash, setClash] = useState<Clash | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadLists() {
    const [s, st, t, p] = await Promise.all([
      get<{ slots: SlotItem[] }>("/api/slots"),
      get<Settings>("/api/settings"),
      get<{ teams: OutsideTeam[] }>("/api/outside-teams"),
      get<{ players: Player[] }>("/api/unsubscribed-players"),
    ]);
    setSlots(s.slots);
    setSettings(st);
    setTeams(t.teams);
    setPlayers(p.players);
    return st;
  }

  useEffect(() => {
    if (!open) return;
    setError(null);
    setClash(null);
    setGuestSearch("");
    setNewPhone("");
    setNewTeam("");
    setFeeInput(null);
    loadLists()
      .then((st) => {
        if (editing) {
          setSlotId(editing.slot.id);
          setInternal(editing.teams.filter((t) => t.kind === "internal").map((t) => t.id));
          setOutside(editing.teams.filter((t) => t.kind === "outside").map((t) => t.id));
          setGuests(editing.guests.map((g) => ({ playerId: g.playerId, internalTeamId: g.internalTeamId })));
          setNotes(editing.notes ?? "");
        } else {
          setSlotId("");
          setInternal(st.internalTeams.map((t) => t.id));
          setOutside([]);
          setGuests([]);
          setNotes("");
        }
      })
      .catch((e) => setError(errorMessage(e)));
  }, [open, editing]);

  const openSlots = useMemo(
    () =>
      (slots ?? [])
        .filter((s) => s.id === editing?.slot.id || (s.status === "booked" && !s.matchDayId))
        .sort((a, b) => a.slotDate.localeCompare(b.slotDate)),
    [slots, editing],
  );
  const slot = openSlots.find((s) => s.id === slotId);
  const teamCount = internal.length + outside.length;
  const fees = settings?.groundFees ?? { ourTeamsPaise: null, withOutsidePaise: null };
  const ruleFee = slot ? groundFeeForMatch(slot.groundFeePaise, outside.length > 0, fees) : null;
  const groundFee = feeInput !== null ? parseRupees(feeInput) : ruleFee;
  const share = slot && groundFee !== null && teamCount > 0 ? groundShare(groundFee, teamCount) : null;
  const feeReason =
    feeInput !== null
      ? null
      : ruleFee !== null && slot && ruleFee !== slot.groundFeePaise
        ? outside.length > 0
          ? `Ground fee when an outside team plays (Settings). The slot was ${formatINR(slot.groundFeePaise)}.`
          : `Ground fee for our teams only (Settings). The slot was ${formatINR(slot.groundFeePaise)}.`
        : outside.length > 0 && fees.withOutsidePaise !== null && ruleFee === fees.withOutsidePaise
          ? "Ground fee when an outside team plays (Settings)."
          : null;
  const matchFee = editing?.matchFeePaise ?? settings?.matchFeePaise ?? null;
  const teamName = (id: string) => settings?.internalTeams.find((t) => t.id === id)?.name ?? id;
  const playerLabel = (p: Player) => `${p.name}${p.sharesName && p.phoneLast4 ? ` (…${p.phoneLast4})` : ""}`;
  const matches = guestSearch.trim()
    ? players.filter((p) => p.name.toLowerCase().includes(guestSearch.trim().toLowerCase()) && !guests.some((g) => g.playerId === p.id))
    : [];

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  function addGuest(playerId: string) {
    setGuests((g) => [...g, { playerId, internalTeamId: internal[0] ?? "" }]);
    setGuestSearch("");
    setNewPhone("");
    setClash(null);
  }

  async function createGuest() {
    setError(null);
    try {
      const res = await post<{ id: string }>("/api/unsubscribed-players", { name: guestSearch.trim(), phone: newPhone || null });
      const fresh = await get<{ players: Player[] }>("/api/unsubscribed-players");
      setPlayers(fresh.players);
      addGuest(res.id);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === "name_clash") {
        const d = e.details as { existing: Clash["existing"] };
        setClash({ name: guestSearch.trim(), phone: newPhone, existing: d.existing });
      } else setError(errorMessage(e));
    }
  }

  async function addTeam() {
    if (!newTeam.trim()) return;
    setError(null);
    try {
      const res = await post<{ id: string }>("/api/outside-teams", { name: newTeam.trim() });
      const fresh = await get<{ teams: OutsideTeam[] }>("/api/outside-teams");
      setTeams(fresh.teams);
      setOutside((o) => [...o, res.id]);
      setNewTeam("");
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Modal title={editing ? "Edit match day" : "New match day"} open={open} onClose={onClose} wide>
      {!slots || !settings ? (
        error ? <FormError message={error} /> : <Loading />
      ) : (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            if (!slotId) return setError("Pick the slot.");
            if (internal.length < 1) return setError("Pick at least one of our teams.");
            if (teamCount < 2) return setError("A match day needs at least two teams.");
            if (guests.some((g) => !internal.includes(g.internalTeamId))) return setError("Each guest must play for one of our teams in this match.");
            if (groundFee === null) return setError("Enter the ground fee for this slot, e.g. 5000.");
            setBusy(true);
            const payload = {
              slotId,
              internalTeamIds: internal,
              outsideTeamIds: outside,
              guests,
              notes: notes.trim() || null,
              groundFeePaise: groundFee,
            };
            try {
              if (editing) {
                await put(`/api/match-days/${editing.id}`, { ...payload, version: editing.version });
                onSaved(editing.id);
              } else {
                const res = await post<{ id: string }>("/api/match-days", payload);
                onSaved(res.id);
              }
              onClose();
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <FormError message={error} />
          <Field label="Slot" hint={openSlots.length === 0 ? "No open slots. Book one on the Slots page first." : undefined}>
            {(id) => (
              <select id={id} className="input" value={slotId} onChange={(e) => { setSlotId(e.target.value); setFeeInput(null); }} disabled={editing?.status === "played"}>
                <option value="">Pick a slot</option>
                {openSlots.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatDate(s.slotDate)}, {formatTime(s.startTime)} · {formatINR(s.groundFeePaise)}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <fieldset className="mb-4">
            <legend className="field-label">Our teams</legend>
            <div className="flex flex-wrap gap-2">
              {settings.internalTeams.map((t) => (
                <label key={t.id} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 has-checked:border-outfield has-checked:bg-paid-bg">
                  <input type="checkbox" className="size-5 accent-outfield" checked={internal.includes(t.id)} onChange={() => setInternal((l) => toggle(l, t.id))} />
                  {t.name}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="mb-4">
            <legend className="field-label">Outside teams sharing the slot</legend>
            <div className="flex flex-wrap gap-2">
              {teams.map((t) => (
                <label key={t.id} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 has-checked:border-outfield has-checked:bg-paid-bg">
                  <input type="checkbox" className="size-5 accent-outfield" checked={outside.includes(t.id)} onChange={() => setOutside((l) => toggle(l, t.id))} />
                  {t.name}
                </label>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <input className="input" placeholder="New outside team name" value={newTeam} onChange={(e) => setNewTeam(e.target.value)} maxLength={60} aria-label="New outside team name" />
              <button type="button" className="btn btn-secondary whitespace-nowrap" onClick={addTeam}>
                Add team
              </button>
            </div>
          </fieldset>

          <fieldset className="mb-4">
            <legend className="field-label">Unsubscribed players (guests)</legend>
            {guests.length > 0 && (
              <ul className="panel mb-2">
                {guests.map((g, i) => {
                  const p = players.find((x) => x.id === g.playerId);
                  return (
                    <li key={g.playerId} className="list-row">
                      <span className="min-w-0 flex-1 truncate">{p ? playerLabel(p) : "Player"}</span>
                      <select
                        className="input w-auto"
                        aria-label={`Team for ${p?.name ?? "guest"}`}
                        value={g.internalTeamId}
                        onChange={(e) => setGuests((all) => all.map((x, j) => (j === i ? { ...x, internalTeamId: e.target.value } : x)))}
                      >
                        {internal.map((t) => (
                          <option key={t} value={t}>
                            {teamName(t)}
                          </option>
                        ))}
                      </select>
                      <button type="button" className="btn btn-secondary btn-small" onClick={() => setGuests((all) => all.filter((_, j) => j !== i))}>
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <input
              className="input"
              placeholder="Type a guest's name"
              aria-label="Find or add a guest"
              value={guestSearch}
              onChange={(e) => {
                setGuestSearch(e.target.value);
                setClash(null);
              }}
              maxLength={60}
            />
            {guestSearch.trim() && (
              <div className="mt-2 rounded-md border border-line bg-pavilion p-2">
                {matches.map((p) => (
                  <button key={p.id} type="button" className="block w-full rounded px-2 py-2 text-left hover:bg-white" onClick={() => addGuest(p.id)}>
                    Add {playerLabel(p)}
                  </button>
                ))}
                <div className="mt-1 flex flex-wrap items-center gap-2 px-2 py-1">
                  <span className="text-sm text-muted">New player "{guestSearch.trim()}"</span>
                  <input
                    className="input w-40"
                    placeholder="Phone (optional)"
                    aria-label="New player's phone"
                    inputMode="tel"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                  />
                  <button type="button" className="btn btn-secondary btn-small" onClick={createGuest}>
                    Create and add
                  </button>
                </div>
                {clash && (
                  <div className="mt-2 rounded-md bg-partial-bg p-3 text-sm text-partial">
                    <p>
                      A player named {clash.existing[0]?.name} already exists. Add that person, or give both a phone number so they stay
                      distinct.
                    </p>
                    {clash.existing.map((x) => (
                      <button key={x.id} type="button" className="btn btn-secondary btn-small mt-2 mr-2" onClick={() => addGuest(x.id)}>
                        Add existing {x.name}
                        {x.phoneLast4 ? ` (…${x.phoneLast4})` : ""}
                      </button>
                    ))}
                    {clash.existing.some((x) => !x.hasPhone) && (
                      <p className="mt-2">To add a different {clash.name}, first give the existing one a phone number on the People page.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </fieldset>

          <Field label="Notes (optional)">
            {(id) => <input id={id} className="input" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} />}
          </Field>

          {slot && (
            <Field
              label="Ground fee for this slot (₹)"
              hint={
                feeReason ??
                (editing?.status === "played" ? "Changing it recalculates what outside teams owe." : "Changes the slot's fee when you save.")
              }
            >
              {(id) => (
                <input
                  id={id}
                  className="input num"
                  inputMode="decimal"
                  value={feeInput ?? (ruleFee !== null ? paiseToInput(ruleFee) : "")}
                  onChange={(e) => setFeeInput(e.target.value)}
                  required
                />
              )}
            </Field>
          )}

          {slot && share !== null && groundFee !== null && (
            <div className="mb-4 rounded-md bg-pavilion p-3 text-sm">
              <p>
                {formatINR(groundFee)} ÷ {teamCount} teams = <strong className="num">{formatINR(share)}</strong> per team.
                {outside.length > 0 ? ` Each outside team owes ${formatINR(share)}; the fund pays our teams' share.` : " The fund pays it all."}
              </p>
              {guests.length > 0 && (
                <p className="mt-1">
                  {guests.length} guest{guests.length > 1 ? "s" : ""} ×{" "}
                  {matchFee !== null ? <strong className="num">{formatINR(matchFee)}</strong> : "match fee (not set yet)"} each.
                </p>
              )}
              <p className="mt-1 text-muted">Charges are raised when the match is marked played.</p>
            </div>
          )}

          <Actions>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {editing ? "Save match day" : "Create match day"}
            </button>
          </Actions>
        </form>
      )}
    </Modal>
  );
}
