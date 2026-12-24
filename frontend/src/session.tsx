import { createContext, useCallback, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, type Session } from "./api";
import { Mark } from "./Mark";
import { Failed } from "./ui";

interface SessionValue extends Session {
  staff: NonNullable<Session["staff"]>;
  reload: () => Promise<void>;
  switchTo: (staffId: number) => Promise<void>;
  signOut: () => Promise<void>;
}

const Context = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = useContext(Context);
  if (!value) throw new Error("useSession needs a SessionGate");
  return value;
}

/** Shows the workspace to signed-in staff. In demo mode it opens as the first sample agent. */
export function SessionGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      let next = await api.session();
      if (!next.staff && next.demo && next.demo_staff.length) {
        await api.demoSignIn(next.demo_staff[0].id);
        next = await api.session();
      }
      setSession(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (failed) {
    return (
      <div className="grid min-h-full place-items-center p-6">
        <div className="card w-full max-w-sm"><Failed error="The support server is not responding" retry={load} /></div>
      </div>
    );
  }
  if (!session) return null;
  if (!session.staff) return <SignIn onDone={load} />;

  const value: SessionValue = {
    ...session,
    staff: session.staff,
    reload: load,
    switchTo: async (id) => {
      await api.demoSignIn(id);
      await load();
    },
    signOut: async () => {
      await api.signOut();
      setSession({ ...session, staff: null });
    },
  };
  // Keyed, so nothing loaded for one person stays on screen for the next.
  return (
    <Context.Provider key={session.staff.id} value={value}>
      {children}
    </Context.Provider>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    try {
      await api.signIn(String(form.get("email")), String(form.get("password")));
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in");
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-5 p-8">
        <span className="brand grid h-12 w-12 place-items-center rounded-2xl text-white shadow-accent"><Mark size={26} /></span>
        <h1>Fernway Support</h1>
        <label className="label">
          Email
          <input name="email" type="email" autoComplete="username" required autoFocus className="field" />
        </label>
        <label className="label">
          Password
          <input name="password" type="password" autoComplete="current-password" required className="field" />
        </label>
        {error && (
          <p role="alert" className="rounded-xl bg-bad-soft px-3 py-2 text-bad">
            {error}
          </p>
        )}
        <button disabled={busy} className="btn btn-primary w-full">
          Sign in
        </button>
      </form>
    </main>
  );
}
