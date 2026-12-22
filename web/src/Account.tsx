// Who is logged in, and the log in / sign up form.
import { useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "./api.ts";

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
  const dialog = useRef<HTMLDialogElement>(null);

  function save(next: Session | null) {
    if (next) localStorage.setItem(KEY, JSON.stringify(next));
    else localStorage.removeItem(KEY);
    setSession(next);
  }

  return {
    session,
    save,
    dialog,
    openLogin: () => dialog.current?.showModal(),
    /** Call the API as the logged-in fan. If the login has expired, log out so the page asks again. */
    async call<T = any>(path: string, body?: unknown): Promise<T> {
      try {
        return await api<T>(path, { token: session?.token, body });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) save(null);
        throw err;
      }
    },
  };
}
export type Account = ReturnType<typeof useSession>;

/** Shown in a panel that needs a login. */
export function LoginPrompt({ account, to }: { account: Account; to: string }) {
  return (
    <p className="notice">
      <button onClick={account.openLogin}>Log in {to}</button>
    </p>
  );
}

export function AccountButton({ session, save, dialog, openLogin }: Account) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      save(await api(`/auth/${mode}`, { body: Object.fromEntries(new FormData(form)) }));
      form.reset();
      dialog.current?.close();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function logOut() {
    // Tell the server to forget this login. If that fails, the token still expires by itself.
    void api("/auth/logout", { token: session?.token, body: {} }).catch(() => {});
    save(null);
  }

  const signup = mode === "signup";
  return (
    <>
      {session ? (
        <div className="account">
          <span>{session.user.name}</span>
          <button className="link" onClick={logOut}>Log out</button>
        </div>
      ) : (
        <button className="link" onClick={openLogin}>Log in</button>
      )}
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
