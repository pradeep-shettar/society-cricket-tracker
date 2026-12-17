import { useEffect, useRef, useState } from "react";
import { errorMessage, post } from "../api";
import { useSession } from "../session";
import type { Me } from "../types";

const JOIN_KEY = "joinCode";

/** Keep the code from a join link (/join?code=…) until sign-in finishes. */
function rememberJoinCode(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  if (code) {
    sessionStorage.setItem(JOIN_KEY, code);
    window.history.replaceState(null, "", window.location.pathname);
  }
  return sessionStorage.getItem(JOIN_KEY);
}

export function SignInPage() {
  const { config, setUser } = useSession();
  const buttonRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [joinCode] = useState(rememberJoinCode);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!config?.googleClientId || config.googleClientId.startsWith("REPLACE_")) {
      setError("Sign-in isn't set up yet: the GOOGLE_CLIENT_ID setting is missing.");
      return;
    }
    const onCredential = async (response: GoogleCredentialResponse) => {
      setBusy(true);
      setError(null);
      try {
        const res = await post<{ user: Me }>("/api/auth/google", { credential: response.credential, joinCode });
        sessionStorage.removeItem(JOIN_KEY);
        setUser(res.user);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy(false);
      }
    };
    const render = () => {
      if (!window.google || !buttonRef.current) return;
      window.google.accounts.id.initialize({ client_id: config.googleClientId, callback: onCredential, use_fedcm_for_prompt: true });
      window.google.accounts.id.renderButton(buttonRef.current, { theme: "filled_black", size: "large", text: "signin_with", shape: "pill", width: 280 });
    };
    if (window.google) return render();
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = render;
    script.onerror = () => setError("Couldn't load Google sign-in. Check your connection and reload.");
    document.head.appendChild(script);
  }, [config, joinCode, setUser]);

  return (
    <div className="flex min-h-dvh flex-col bg-board text-white">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-6 py-12">
        <svg viewBox="0 0 64 64" className="mb-6 size-16" aria-hidden>
          <circle cx="32" cy="32" r="24" fill="#b42318" />
          <path d="M18 14c8 11 8 25 0 36M46 14c-8 11-8 25 0 36" fill="none" stroke="#fff" strokeWidth="2.5" strokeDasharray="4 4" />
        </svg>
        <h1 className="font-display text-5xl font-semibold text-white">{config?.clubName ?? "Society Cricket"}</h1>
        <p className="mt-3 text-lg text-white/80">
          Dues, match days and the club fund, in one place for every member.
        </p>
        <p className="mt-3 text-white/70">
          See who has paid the quarterly subscription, what outside teams and guest players owe after each match, what
          was spent on the ground and balls, and pay the club by UPI.
        </p>
        {joinCode && (
          <p className="mt-6 rounded-md bg-white/10 px-4 py-3">
            You opened the club's join link. Sign in with Google, then pick your name.
          </p>
        )}
        <div className="mt-8 min-h-11" ref={buttonRef} aria-busy={busy} />
        {busy && <p className="mt-3 text-white/80">Signing you in…</p>}
        {error && (
          <p role="alert" className="mt-4 rounded-md bg-white px-4 py-3 text-unpaid">
            {error}
          </p>
        )}
        <p className="mt-10 text-sm text-white/60">
          New member? Ask an admin for the join link posted in the WhatsApp group.
        </p>
        <p className="mt-3 text-sm">
          <a href="/privacy" className="text-white/80 underline">
            Privacy policy
          </a>
        </p>
      </div>
    </div>
  );
}
