import { Ellipsis, MapPin, Package, ShieldAlert, ShieldCheck, Truck } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, type ActionKind, type Order, type OrderAction, type Ticket } from "../api";
import { clock, day, firstName, money, REASONS, topic } from "../format";
import { useSession } from "../session";
import { Avatar, Failed, Loading, MenuItem, Popover, usePolling, useToast } from "../ui";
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
    <div className="grid gap-4">
      <section className="card p-5">
        <div className="flex items-center gap-3">
          <Avatar name={ticket.customer_name} size="lg" />
          <div className="min-w-0">
            <p className="truncate text-base font-semibold">{ticket.customer_name}</p>
            {ticket.customer_email && <p className="truncate text-muted">{ticket.customer_email}</p>}
          </div>
        </div>
        <div className="mt-4 flex min-h-9 items-center justify-between gap-2">
          {data.verified ? (
            <span className="badge badge-good"><ShieldCheck size={14} aria-hidden="true" /> Identity verified</span>
          ) : (
            <>
              <span className="badge"><ShieldAlert size={14} aria-hidden="true" /> Not verified</span>
              {ticket.status !== "resolved" && (
                <button className="btn btn-sm" onClick={() => run(() => api.askToVerify(ticket.id), "Asked the customer to verify")}>Ask to verify</button>
              )}
            </>
          )}
        </div>
      </section>

      {pending.map((a) => (
        <Approval key={a.id} action={a} order={data.orders.find((o) => o.id === a.order_id)} onDone={done} />
      ))}

      <Section title="Orders">
        {data.orders.length === 0 && <p className="text-muted">No order linked yet</p>}
        <ul className="space-y-3">
          {data.orders.map((o) => (
            <li key={o.id} className="well p-4">
              <div className="flex items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft text-accent-ink"><Package size={18} aria-hidden="true" /></span>
                <div className="mr-auto">
                  <p className="font-semibold">{o.id}</p>
                  <p className="text-xs text-muted">{o.status}, {day(o.placed_at)}</p>
                </div>
                <Popover className="btn btn-sm btn-icon" label={`Actions for ${o.id}`} button={<Ellipsis size={16} />}>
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
              {!o.mine && <p className="badge badge-warn mt-3">{ticket.verified_email ? `Order belongs to ${o.customer}` : "Not confirmed as theirs"}</p>}
              <ul className="mt-3 space-y-1">
                {o.items.map((item) => (
                  <li key={item.name} className="flex justify-between gap-3">
                    <span className="truncate">{item.name}</span>
                    <span className="tabular-nums">{money(item.price)}</span>
                  </li>
                ))}
                {o.payments.length > 1 && (
                  <li className="flex justify-between font-medium text-warn"><span>Charged {o.payments.length} times</span><span className="tabular-nums">{money(o.paid)}</span></li>
                )}
                {o.refunded > 0 && (
                  <li className="flex justify-between text-muted"><span>Refunded</span><span className="tabular-nums">{money(-o.refunded)}</span></li>
                )}
              </ul>
              <div className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-muted">
                <p className="flex items-center gap-2"><MapPin size={14} className="shrink-0" aria-hidden="true" /> {o.address_line}</p>
                {o.tracking && <p className="flex items-center gap-2"><Truck size={14} className="shrink-0" aria-hidden="true" /> <span className="truncate">{o.carrier} {o.tracking}</span></p>}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {past.length > 0 && (
        <Section title="Requests">
          <ul className="space-y-3">
            {past.map((a) => (
              <li key={a.id}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{a.title} {a.kind === "refund" && money(a.amount)}</span>
                  <span className={`badge ${a.state === "executed" ? "badge-good" : ""}`}>{STATE[a.state]}</span>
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
          <ul className="space-y-2">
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
            <ul className="space-y-2">
              {ticket.routing.considered.map((c) => (
                <li key={c.staff_id} className="flex justify-between gap-3">
                  <span className={`flex items-center gap-2 ${c.name === ticket.assignee ? "font-semibold" : ""}`}><Avatar name={c.name} look={c.name === ticket.assignee ? "agent" : "customer"} size="sm" /> {firstName(c.name)}</span>
                  <span className="self-center text-right text-xs text-muted">{c.why}</span>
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card p-5">
      <h2 className="mb-3 text-[15px]">{title}</h2>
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
      toast(approve ? { refund: `${money(a.amount)} refunded`, change_address: "Address changed", cancel_order: "Order cancelled" }[a.kind] : "Request declined");
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    setBusy(false);
    onDone();
  }

  return (
    <section className="hero p-5">
      <span className="badge badge-white">Needs a decision</span>
      {a.kind === "change_address" ? (
        <>
          <p className="mt-3 text-xl font-semibold">{a.title}</p>
          <p className="mt-1">{a.address_line}</p>
        </>
      ) : (
        <>
          <p className="mt-3 text-[32px] leading-none font-semibold tracking-tight tabular-nums">{money(a.amount)}</p>
          <p className="mt-2">
            {a.params.reason ? REASONS[a.params.reason] : a.title}{items && `, ${items}`}
          </p>
        </>
      )}
      {a.decision && <div className="mt-4 rounded-xl bg-white px-3.5 py-3 text-ink"><Rules rules={a.decision.rules} /></div>}
      {own || above ? (
        <p className="mt-4 font-medium">{own ? "Someone else has to approve your request" : "Needs a team lead"}</p>
      ) : declining ? (
        <form
          className="mt-4 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            decide(false);
          }}
        >
          <input autoFocus className="field w-full text-ink" placeholder="Reason, shown to the customer" aria-label="Reason, shown to the customer" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          <div className="flex gap-2">
            <button className="btn btn-white" disabled={busy || !note.trim()}>Decline</button>
            <button type="button" className="btn btn-clear" onClick={() => setDeclining(false)}>Back</button>
          </div>
        </form>
      ) : (
        <div className="mt-4 flex gap-2">
          <button className="btn btn-white flex-1" disabled={busy} onClick={() => decide(true)}>{a.kind === "refund" ? `Refund ${money(a.amount)}` : "Approve"}</button>
          <button className="btn btn-clear" onClick={() => setDeclining(true)}>Decline</button>
        </div>
      )}
    </section>
  );
}
