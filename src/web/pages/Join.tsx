import { useState } from "react";
import { errorMessage, post, useApi } from "../api";
import { ErrorNote, FormError, Loading } from "../components/ui";
import { useSession } from "../session";

export function JoinPage() {
  const { user, refresh, signOut, config } = useSession();
  const { data, error, loading, reload } = useApi<{ names: { id: string; name: string }[] }>("/api/join/names");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const status = user?.status;

  return (
    <div className="min-h-dvh">
      <header className="bg-board px-4 py-4 text-white">
        <div className="mx-auto max-w-md">
          <p className="font-display text-2xl font-semibold">{config?.clubName ?? "Society Cricket"}</p>
          <p className="text-sm text-white/70">Signed in as {user?.email}</p>
        </div>
      </header>
      <main className="mx-auto max-w-md px-4 py-8">
        {status === "pending" ? (
          <div className="panel p-5">
            <h1 className="text-3xl">Waiting for approval</h1>
            <p className="mt-2">
              You asked to join as <strong>{user?.subscriberName}</strong>. An admin will approve it soon; then this page opens
              the club's records.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button className="btn btn-primary" onClick={() => void refresh()}>
                Check again
              </button>
              <button className="btn btn-secondary" onClick={() => setPicked("")}>
                I picked the wrong name
              </button>
            </div>
          </div>
        ) : (
          <div>
            <h1 className="text-3xl">Which one is you?</h1>
            <p className="mt-2 text-muted">
              {status === "rejected"
                ? "Your last request wasn't approved. Pick your name again, or ask an admin."
                : "Tap your name. An admin approves it once, and you're in."}
            </p>
          </div>
        )}

        {(status !== "pending" || picked !== null) && (
          <div className="mt-6">
            {error && <ErrorNote message={error} onRetry={reload} />}
            {loading && <Loading />}
            {data && data.names.length === 0 && (
              <p className="panel px-4 py-5 text-muted">No names are waiting to be claimed. Ask an admin to add yours.</p>
            )}
            {data && data.names.length > 0 && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!picked) return setFormError("Tap your name first.");
                  setBusy(true);
                  setFormError(null);
                  try {
                    await post("/api/join", { subscriberId: picked });
                    setPicked(null);
                    await refresh();
                  } catch (err) {
                    setFormError(errorMessage(err));
                    void reload();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <FormError message={formError} />
                <fieldset>
                  <legend className="sr-only">Your name</legend>
                  <ul className="panel">
                    {data.names.map((n) => (
                      <li key={n.id} className="border-t border-line first:border-t-0">
                        <label className="flex cursor-pointer items-center gap-3 px-4 py-3 has-checked:bg-paid-bg">
                          <input
                            type="radio"
                            name="subscriber"
                            value={n.id}
                            checked={picked === n.id}
                            onChange={() => setPicked(n.id)}
                            className="size-5 accent-outfield"
                          />
                          <span className="text-lg">{n.name}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
                <button type="submit" className="btn btn-primary mt-4 w-full" disabled={busy || !picked}>
                  This is me
                </button>
              </form>
            )}
          </div>
        )}

        <button className="mt-10 text-muted underline" onClick={() => void signOut()}>
          Sign out
        </button>
      </main>
    </div>
  );
}
