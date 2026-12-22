// The log in / sign up button and form.
import { useRef, useState, type FormEvent } from "react";

export interface Session {
  token: string;
  user: { id: number; name: string; email: string; role: string };
}
const KEY = "krikbuzz-session";

function savedSession(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function useSession() {
  const [session, setSession] = useState(savedSession);
  return {
    session,
    save(next: Session | null) {
      if (next) localStorage.setItem(KEY, JSON.stringify(next));
      else localStorage.removeItem(KEY);
      setSession(next);
    },
  };
}

export function Account({ session, save }: ReturnType<typeof useSession>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      const body = await res.json();
      if (!res.ok) return setError(body.error);
      save(body);
      form.reset();
      dialog.current?.close();
    } catch {
      setError("No connection. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function logOut() {
    // Tell the server to forget this login. If that fails, the token still expires by itself.
    void fetch("/api/auth/logout", { method: "POST", headers: { authorization: `Bearer ${session?.token}` } }).catch(() => {});
    save(null);
  }

  if (session) {
    return (
      <div className="account">
        <span>{session.user.name}</span>
        <button className="link" onClick={logOut}>Log out</button>
      </div>
    );
  }
  const signup = mode === "signup";
  return (
    <>
      <button className="link" onClick={() => dialog.current?.showModal()}>Log in</button>
      <dialog ref={dialog} aria-labelledby="account-title">
        <form onSubmit={submit}>
          <h2 id="account-title">{signup ? "Create your account" : "Log in"}</h2>
          {signup && <label>Name<input name="name" required maxLength={50} autoComplete="name" /></label>}
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>
            Password
            <input name="password" type="password" required minLength={signup ? 6 : 1}
              autoComplete={signup ? "new-password" : "current-password"} />
          </label>
          {signup && <p className="hint">At least 6 characters.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <button disabled={busy}>{busy ? "Please wait…" : signup ? "Create account" : "Log in"}</button>
          <button type="button" className="link" onClick={() => { setMode(signup ? "login" : "signup"); setError(""); }}>
            {signup ? "I already have an account" : "Create an account"}
          </button>
          <button type="button" className="link" onClick={() => dialog.current?.close()}>Close</button>
        </form>
      </dialog>
    </>
  );
}
