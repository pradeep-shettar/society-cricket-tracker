import { useState } from "react";
import { del, errorMessage, post, useApi } from "../api";
import { useSession } from "../session";
import { FormError } from "./ui";

/**
 * Lets an admin or the owner say which subscriber they are, so Home can show
 * their own dues. (New members pick their name when they first sign in.)
 */
export function PickMyName({ onLinked }: { onLinked?: () => void }) {
  const { refresh } = useSession();
  const { data, error } = useApi<{ names: { id: string; name: string }[] }>("/api/join/names");
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const names = data?.names ?? [];

  return (
    <form
      className="panel mb-6 p-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!picked) return setFormError("Choose your name first.");
        setBusy(true);
        setFormError(null);
        try {
          await post("/api/join", { subscriberId: picked });
          await refresh();
          onLinked?.();
        } catch (err) {
          setFormError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label htmlFor="my-name" className="font-display text-2xl font-semibold">
        Which subscriber are you?
      </label>
      <p className="mt-1 text-muted">Choose your name so Home shows your own dues and lets you pay them.</p>
      <FormError message={formError ?? error} />
      {data && names.length === 0 ? (
        <p className="mt-3 text-muted">Every subscriber already has a login. Add yourself in People first.</p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <select
            id="my-name"
            className="input min-w-0 flex-1"
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
            disabled={!data}
          >
            <option value="">{data ? "Choose your name" : "Loading names…"}</option>
            {names.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-primary" disabled={busy || !picked}>
            This is me
          </button>
        </div>
      )}
    </form>
  );
}

/** On More: which name this login belongs to, and a way to undo a wrong pick. */
export function MyNameLink() {
  const { user, isAdmin, refresh } = useSession();
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  if (!user) return null;
  if (!user.subscriberId) {
    return isAdmin ? <p className="mt-3 text-muted">Not linked to a subscriber yet. Choose your name on Home.</p> : null;
  }
  return (
    <div className="mt-3">
      <p>
        You're <strong>{user.subscriberName}</strong> in the subscribers list.
      </p>
      {isAdmin && (
        <>
          <FormError message={formError} />
          <button
            className="btn btn-secondary btn-small mt-2"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFormError(null);
              try {
                await del("/api/join");
                await refresh();
              } catch (err) {
                setFormError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            That's not me
          </button>
        </>
      )}
    </div>
  );
}
