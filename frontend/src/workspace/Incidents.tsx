import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type Incident } from "../api";
import { ago, clock, since } from "../format";
import { useSession } from "../session";
import { Dialog, Empty, Failed, Loading, usePolling, useToast } from "../ui";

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
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Incidents</h1>
        {lead && <button className="btn" onClick={() => setReporting(true)}>Report a problem</button>}
      </div>
      {error && !data ? <Failed error={error} retry={refresh} /> : !data ? <Loading /> : (
        <>
          {now.length === 0 && <Empty>No unusual spikes</Empty>}
          {now.map((i) => <Card key={`${i.id}${i.status}`} incident={i} lead={lead} onChanged={refresh} />)}
          {past.length > 0 && (
            <section>
              <h2 className="mb-2 text-base font-semibold">Resolved</h2>
              <ul className="panel divide-y divide-line">
                {past.map((i) => (
                  <li key={i.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-3">
                    <span className="font-medium">{i.title}</span>
                    <span className="text-muted">{i.chats.length} chats, closed {clock(i.closed_at!)} by {i.closed_by}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {reporting && <ReportDialog onClose={() => setReporting(false)} onDone={() => (setReporting(false), refresh())} />}
    </div>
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
    <section className="panel p-5" aria-label={i.title}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <h2 className="text-lg font-semibold">{i.title}</h2>
        <span className={`rounded-sm px-2 py-0.5 font-medium ${suggested ? "bg-soon-bg text-soon" : "bg-late-bg text-late"}`}>
          {suggested ? "New spike" : "Active"}
        </span>
      </div>
      <p className="text-muted">
        {i.chats.length} {i.chats.length === 1 ? "chat" : "chats"}
        {suggested && i.expected != null && `, usually ${i.expected < 1 ? "none" : `about ${Math.round(i.expected)}`} in two hours`}
        {!suggested && `, opened ${since(i.opened_at!)} by ${i.opened_by}`}
        {i.open_tickets > 0 && `, ${i.open_tickets} open tickets`}
      </p>
      <Timeline incident={i} />

      <div className="mt-5 grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-1 font-semibold">Customers</h3>
          <ul className="max-h-72 divide-y divide-line overflow-y-auto">
            {i.chats.map((c) => (
              <li key={c.id}>
                <Link to={c.ticket_id && c.ticket_status !== "resolved" ? `/dashboard/inbox/${c.ticket_id}` : `/dashboard/conversations/${c.id}`} className="block py-2 hover:underline">
                  <span className="flex justify-between gap-2"><span className="font-medium">{c.customer_name}</span><span className="text-muted tabular-nums">{ago(c.at)}</span></span>
                  <span className="block truncate text-muted">{c.message}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3">
          {!lead ? (
            <Block label="Reply to new chats"><p>{i.reply}</p></Block>
          ) : ending ? (
            <>
              <label className="block font-semibold">Message to all {i.chats.length}
                <textarea className="field mt-1 block w-full font-normal" rows={4} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
              </label>
              {i.open_tickets > 0 && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 accent-pine" checked={close} onChange={() => setClose(!close)} /> Close their {i.open_tickets} open tickets
                </label>
              )}
              <div className="flex gap-2">
                <button className="btn btn-primary" disabled={busy || message.trim().length < 3} onClick={() => run(() => api.resolveIncident(i.id, message, close), "Incident resolved")}>Send and resolve</button>
                <button className="btn" onClick={() => setEnding(false)}>Back</button>
              </div>
            </>
          ) : (
            <>
              {suggested && (
                <label className="block font-semibold">Problem
                  <input className="field mt-1 block w-full font-normal" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
                </label>
              )}
              <label className="block font-semibold">Reply to {suggested ? "these and new chats" : "new chats"}
                <textarea className="field mt-1 block w-full font-normal" rows={4} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                {suggested ? (
                  <>
                    <button className="btn btn-primary" disabled={busy || title.trim().length < 3 || reply.trim().length < 3} onClick={() => run(() => api.openIncident(i.id, title, reply), `Sent to ${untold} customers`)}>
                      Send to {untold} and open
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
      </div>
    </section>
  );
}

const Block = ({ label, children }: { label: string; children: ReactNode }) => <div><h3 className="mb-1 font-semibold">{label}</h3>{children}</div>;

/** When the chats came in, one dot each, over the last two hours before the newest. */
function Timeline({ incident }: { incident: Incident }) {
  const times = incident.chats.map((c) => new Date(c.at).getTime()).sort((a, b) => a - b);
  if (times.length < 2) return null;
  const end = Math.max(times.at(-1)!, Date.now()), start = times[0], span = end - start || 1;
  return (
    <div className="mt-4" role="img" aria-label={`${times.length} chats since ${clock(incident.chats.at(-1)!.at)}`}>
      <div className="relative mx-1.5 h-3 before:absolute before:top-1.5 before:-right-1.5 before:-left-1.5 before:h-px before:bg-line">
        {times.map((t, i) => <span key={i} className="absolute top-0 h-3 w-3 -translate-x-1/2 rounded-full border-2 border-white bg-clay" style={{ left: `${((t - start) / span) * 100}%` }} />)}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted"><span>{since(new Date(start).toISOString())}</span><span>now</span></div>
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
        <label className="block font-medium">What customers will say
          <input required minLength={3} maxLength={80} autoFocus placeholder="Payment fails at checkout" className="field mt-1 block w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block font-medium">Reply to new chats
          <textarea required minLength={3} maxLength={1000} rows={4} className="field mt-1 block w-full" value={reply} onChange={(e) => setReply(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-late">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button className="btn btn-primary">Open incident</button>
        </div>
      </form>
    </Dialog>
  );
}
