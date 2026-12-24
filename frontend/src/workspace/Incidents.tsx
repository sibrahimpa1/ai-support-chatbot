import { CircleCheck, History, Megaphone, MessagesSquare, Plus, SendHorizontal, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type Incident } from "../api";
import { ago, clock, plural, since } from "../format";
import { useSession } from "../session";
import { Avatar, CardHead, Chip, Dialog, Empty, Failed, Loading, Page, usePolling, useToast } from "../ui";

export default function Incidents() {
  const { staff } = useSession();
  const { data, error, refresh: reload } = usePolling(api.incidents, 8000);
  const refresh = () => {
    reload();
    window.dispatchEvent(new Event("incidents-changed")); // The badge in the navigation.
  };
  const [reporting, setReporting] = useState(false);
  const lead = staff.role === "lead";
  const now = data?.filter((i) => i.status !== "resolved") ?? [];
  const past = data?.filter((i) => i.status === "resolved") ?? [];
  return (
    <Page title="Incidents" sub="Many chats, one problem" actions={lead && <button className="btn" onClick={() => setReporting(true)}><Plus size={16} aria-hidden="true" /> Report a problem</button>}>
      {error && !data ? <Failed error={error} retry={refresh} /> : !data ? <Loading /> : (
        <>
          {now.length === 0 && <div className="card"><Empty icon={CircleCheck}>No unusual spikes</Empty></div>}
          {now.map((i) => <Card key={`${i.id}${i.status}`} incident={i} lead={lead} onChanged={refresh} />)}
          {past.length > 0 && (
            <section className="card">
              <CardHead icon={History} title="Resolved" />
              <ul className="rows">
                {past.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-6 py-4">
                    <div className="mr-auto">
                      <p className="font-semibold">{i.title}</p>
                      <p className="text-muted">Closed {clock(i.closed_at!)} by {i.closed_by}</p>
                    </div>
                    <span className="badge badge-good">{plural(i.chats.length, "chat")} answered</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {reporting && <ReportDialog onClose={() => setReporting(false)} onDone={() => (setReporting(false), refresh())} />}
    </Page>
  );
}

function Card({ incident: i, lead, onChanged }: { incident: Incident; lead: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(i.title);
  const [reply, setReply] = useState(i.reply);
  const [ending, setEnding] = useState(false);
  const [message, setMessage] = useState("This is fixed now. Please try again, and write here if anything still looks wrong.");
  const [close, setClose] = useState(true);
  const [busy, setBusy] = useState(false);
  const suggested = i.status === "suggested";
  const untold = i.chats.filter((c) => !c.told).length;

  async function run(call: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await call();
      toast(done);
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    setBusy(false);
    onChanged();
  }

  return (
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_420px]" aria-label={i.title}>
      <div className="hero p-6 lg:col-span-2 lg:px-8">
        <div className="flex flex-wrap items-end gap-x-12 gap-y-6">
          <div className="min-w-64 flex-1">
            <span className="badge badge-white">{suggested ? "New spike" : `Active since ${since(i.opened_at!)}`}</span>
            <h2 className="mt-3 text-2xl leading-tight first-letter:uppercase">{i.title}</h2>
            <dl className="mt-5 flex flex-wrap gap-x-10 gap-y-3">
              {[
                [String(i.chats.length), i.chats.length === 1 ? "chat" : "chats"],
                ...(suggested && i.expected != null ? [[i.expected < 1 ? "0" : String(Math.round(i.expected)), "usual in 2 hours"]] : []),
                [String(i.open_tickets), i.open_tickets === 1 ? "open ticket" : "open tickets"],
              ].map(([value, label]) => (
                <div key={label} className="flex flex-col-reverse"><dt>{label}</dt><dd className="text-[32px] leading-10 font-semibold tracking-tight tabular-nums">{value}</dd></div>
              ))}
            </dl>
          </div>
          <Timeline incident={i} />
        </div>
      </div>

      <div className="card self-start">
        <CardHead icon={MessagesSquare} title="Customers" />
        <ul className="rows max-h-[428px] overflow-y-auto">
          {i.chats.length === 0 && <li className="px-6 py-8 text-center text-muted">Nobody has written about it yet</li>}
          {i.chats.map((c) => (
            <li key={c.id}>
              <Link to={c.ticket_id && c.ticket_status !== "resolved" ? `/dashboard/inbox/${c.ticket_id}` : `/dashboard/conversations/${c.id}`} className="flex items-center gap-3 px-6 py-3.5 transition-colors hover:bg-well">
                <Avatar name={c.customer_name} />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{c.customer_name}</span>
                  <span className="block truncate text-muted">{c.message}</span>
                </span>
                {c.told > 0 && <span className="badge badge-good max-sm:hidden">Answered</span>}
                <span className="text-xs text-muted tabular-nums">{ago(c.at)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>

      <div className="card space-y-4 self-start p-6">
        {!lead ? (
          <><Chip icon={Megaphone}>Reply to new chats</Chip><p className="well p-4">{i.reply}</p></>
        ) : ending ? (
          <>
            <Chip icon={CircleCheck}>It is fixed</Chip>
            <label className="label">Message to all {i.chats.length}
              <textarea className="field" rows={5} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
            </label>
            {i.open_tickets > 0 && (
              <label className="flex items-center gap-3">
                <input type="checkbox" checked={close} onChange={() => setClose(!close)} /> Close their {plural(i.open_tickets, "open ticket")}
              </label>
            )}
            <div className="flex gap-2">
              <button className="btn btn-primary" disabled={busy || message.trim().length < 3} onClick={() => run(() => api.resolveIncident(i.id, message, close), "Incident resolved")}>Send and resolve</button>
              <button className="btn" onClick={() => setEnding(false)}>Back</button>
            </div>
          </>
        ) : (
          <>
            <Chip icon={suggested ? Sparkles : Megaphone}>{suggested ? "Answer them together" : "Reply to new chats"}</Chip>
            {suggested && (
              <label className="label">Problem
                <input className="field" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
            )}
            <label className="label">{suggested ? "Reply, also to new chats" : <span className="sr-only">Reply to new chats</span>}
              <textarea className="field" rows={5} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
              {suggested ? (
                <>
                  <button className="btn btn-primary" disabled={busy || title.trim().length < 3 || reply.trim().length < 3} onClick={() => run(() => api.openIncident(i.id, title, reply), `Sent to ${plural(untold, "customer")}`)}>
                    <SendHorizontal size={16} aria-hidden="true" /> Send to {untold} and open
                  </button>
                  <button className="btn" disabled={busy} onClick={() => run(() => api.dismissIncident(i.id), "Spike dismissed")}>Not an incident</button>
                </>
              ) : (
                <>
                  <button className="btn btn-primary" onClick={() => setEnding(true)}>Resolve</button>
                  {reply !== i.reply && <button className="btn" disabled={busy || reply.trim().length < 3} onClick={() => run(() => api.editIncident(i.id, reply), "Reply updated")}>Save reply</button>}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/** Chats per ten minutes over the last two hours. */
function Timeline({ incident }: { incident: Incident }) {
  const minutes = incident.chats.map((c) => (Date.now() - new Date(c.at).getTime()) / 60000);
  const bars = Array.from({ length: 12 }, (_, k) => minutes.filter((m) => m >= (11 - k) * 10 && m < (12 - k) * 10).length);
  const most = Math.max(...bars);
  if (!most) return null;
  return (
    <div className="w-full max-w-sm" role="img" aria-label={`${bars.reduce((a, b) => a + b, 0)} chats in the last two hours`}>
      <div className="flex h-24 items-end gap-1.5">
        {bars.map((n, k) => (
          <span key={k} title={`${n} ${n === 1 ? "chat" : "chats"}`} className={`flex-1 rounded-md ${n ? "bg-white" : "bg-white/20"}`} style={{ height: n ? `${(n / most) * 100}%` : 6 }} />
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs"><span>2h ago</span><span>now</span></div>
    </div>
  );
}

function ReportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState("");
  const [reply, setReply] = useState("We know about this problem and we're working on it. We'll write to you here as soon as it's fixed.");
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog title="Report a problem" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          api.reportIncident(title, reply).then(onDone, (x: Error) => setError(x.message));
        }}
      >
        <label className="label">What customers will say
          <input required minLength={3} maxLength={80} autoFocus placeholder="Payment fails at checkout" className="field" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="label">Reply to new chats
          <textarea required minLength={3} maxLength={1000} rows={4} className="field" value={reply} onChange={(e) => setReply(e.target.value)} />
        </label>
        {error && <p role="alert" className="rounded-xl bg-bad-soft px-3 py-2 text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button className="btn btn-primary">Open incident</button>
        </div>
      </form>
    </Dialog>
  );
}
