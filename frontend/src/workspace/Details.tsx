import { Check } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type ActionKind, type Order, type OrderAction, type Ticket } from "../api";
import { clock, day, firstName, money, REASONS, topic } from "../format";
import { useSession } from "../session";
import { Failed, Loading, MenuItem, Popover, usePolling, useToast } from "../ui";
import { ActionDialog, Rules } from "./ActionDialog";

const STATE = { pending: "Waiting", executed: "Done", declined: "Declined", reversed: "Undone", quoted: "Started" };

/** What an agent needs next to the conversation: requests to decide, orders, history. */
export default function Details({ ticket, onChanged }: { ticket: Ticket; onChanged: () => void }) {
  const toast = useToast();
  const { data, error, refresh } = usePolling(() => api.context(ticket.id), 5000, [ticket.id]);
  const [acting, setActing] = useState<{ order: Order; kind: ActionKind } | null>(null);

  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;

  const done = () => {
    refresh();
    onChanged();
  };
  async function run(call: () => Promise<unknown>, message: string) {
    try {
      await call();
      toast(message);
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    done();
  }
  const pending = data.actions.filter((a) => a.state === "pending");
  const past = data.actions.filter((a) => a.state !== "pending");

  return (
    <div className="divide-y divide-line">
      <Section>
        <p className="font-semibold">{ticket.customer_name}</p>
        {ticket.customer_email && <p className="truncate text-muted">{ticket.customer_email}</p>}
        <p className="mt-1.5 flex items-center justify-between gap-2">
          {data.verified ? (
            <span className="flex items-center gap-1 text-good"><Check size={14} /> Identity verified</span>
          ) : (
            <>
              <span className="text-muted">Not verified</span>
              {ticket.status !== "resolved" && (
                <button className="link" onClick={() => run(() => api.askToVerify(ticket.id), "Asked the customer to verify")}>Ask to verify</button>
              )}
            </>
          )}
        </p>
      </Section>

      {pending.map((a) => (
        <Approval key={a.id} action={a} order={data.orders.find((o) => o.id === a.order_id)} onDone={done} />
      ))}

      <Section title="Orders">
        {data.orders.length === 0 && <p className="text-muted">No order linked yet</p>}
        <ul className="space-y-4">
          {data.orders.map((o) => (
            <li key={o.id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{o.id}</p>
                  <p className="text-muted">{o.status}, {day(o.placed_at)}</p>
                </div>
                <Popover className="btn" button="Actions">
                  {(close) => (
                    <>
                      {(["refund", "change_address", "cancel_order"] as const).map((kind) => (
                        <MenuItem key={kind} onClick={() => (setActing({ order: o, kind }), close())}>
                          {{ refund: "Refund", change_address: "Change address", cancel_order: "Cancel order" }[kind]}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </Popover>
              </div>
              {!o.mine && <p className="mt-1 text-soon">Order belongs to {o.customer}</p>}
              <ul className="mt-1.5">
                {o.items.map((item) => (
                  <li key={item.name} className="flex justify-between gap-3">
                    <span className="truncate">{item.name}</span>
                    <span className="tabular-nums">{money(item.price)}</span>
                  </li>
                ))}
                {o.payments.length > 1 && (
                  <li className="flex justify-between text-soon"><span>Charged {o.payments.length} times</span><span className="tabular-nums">{money(o.paid)}</span></li>
                )}
                {o.refunded > 0 && (
                  <li className="flex justify-between text-muted"><span>Refunded</span><span className="tabular-nums">{money(-o.refunded)}</span></li>
                )}
              </ul>
              <p className="mt-1 text-muted">{o.address_line}</p>
              {o.tracking && <p className="truncate text-muted">{o.carrier} {o.tracking}</p>}
            </li>
          ))}
        </ul>
      </Section>

      {past.length > 0 && (
        <Section title="Requests">
          <ul className="space-y-2.5">
            {past.map((a) => (
              <li key={a.id}>
                <div className="flex justify-between gap-2">
                  <span>{a.title} {a.kind === "refund" && money(a.amount)}</span>
                  <span className={a.state === "executed" ? "text-good" : "text-muted"}>{STATE[a.state]}</span>
                </div>
                <div className="flex justify-between gap-2 text-xs text-muted">
                  <span>{a.order_id} · {a.decided_by === "policy" ? "Automatic" : a.decided_by} · {clock(a.created_at)}</span>
                  {a.reversible && <button className="link" onClick={() => run(() => api.reverse(a.id), "Undone")}>Undo</button>}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {data.earlier.length > 0 && (
        <Section title="Earlier chats">
          <ul className="space-y-1">
            {data.earlier.map((c) => (
              <li key={c.id}>
                <Link to={`/dashboard/conversations/${c.id}`} className="flex justify-between gap-2 hover:underline">
                  <span>{topic(c.intent)}</span>
                  <span className="text-muted">{day(c.created_at)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {ticket.routing && ticket.status !== "resolved" && (
        <Section title={ticket.assignee ? `Why ${firstName(ticket.assignee)}` : "Why it is waiting"}>
          {ticket.routing.considered.length ? (
            <ul className="space-y-1">
              {ticket.routing.considered.map((c) => (
                <li key={c.staff_id} className="flex justify-between gap-3">
                  <span className={c.name === ticket.assignee ? "font-semibold" : ""}>{firstName(c.name)}</span>
                  <span className="text-right text-muted">{c.why}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">Set by {ticket.routing.by}</p>
          )}
        </Section>
      )}

      {acting && (
        <ActionDialog
          ticketId={ticket.id}
          order={acting.order}
          kind={acting.kind}
          onClose={() => setActing(null)}
          onDone={(a) => {
            setActing(null);
            toast(a.state === "pending" ? "Sent for approval" : `${a.title} done`, a.reversible ? { undo: () => run(() => api.reverse(a.id), "Undone") } : undefined);
            done();
          }}
        />
      )}
    </div>
  );
}

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="px-4 py-3.5">
      {title && <h2 className="mb-1.5 text-xs font-medium text-muted">{title}</h2>}
      {children}
    </section>
  );
}

function Approval({ action: a, order, onDone }: { action: OrderAction; order?: Order; onDone: () => void }) {
  const { staff } = useSession();
  const toast = useToast();
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const own = a.requested_by_id === staff.id;
  const above = a.decision?.approver === "lead" && staff.role !== "lead";
  const items = a.params.items?.map((i) => order?.items[i]?.name).filter(Boolean).join(", ");

  async function decide(approve: boolean) {
    setBusy(true);
    try {
      await api.decide(a.id, approve, note);
      toast(approve ? `${money(a.amount)} refunded` : "Request declined");
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    setBusy(false);
    onDone();
  }

  return (
    <Section title="Waiting for a decision">
      <p className="text-lg font-semibold tabular-nums">{money(a.amount)} refund</p>
      <p className="text-muted">
        {a.params.reason && REASONS[a.params.reason]}{items && `, ${items}`}
      </p>
      {a.decision && <Rules rules={a.decision.rules} />}
      {own || above ? (
        <p className="mt-3 text-muted">{own ? "Someone else has to approve your request" : "Needs a team lead"}</p>
      ) : declining ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            decide(false);
          }}
        >
          <input autoFocus className="field w-full" placeholder="Reason, shown to the customer" aria-label="Reason, shown to the customer" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <button className="btn" disabled={busy || !note.trim()}>Decline</button>
            <button type="button" className="btn btn-quiet" onClick={() => setDeclining(false)}>Back</button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex gap-2">
          <button className="btn btn-primary" disabled={busy} onClick={() => decide(true)}>Refund {money(a.amount)}</button>
          <button className="btn" onClick={() => setDeclining(true)}>Decline</button>
        </div>
      )}
    </Section>
  );
}

