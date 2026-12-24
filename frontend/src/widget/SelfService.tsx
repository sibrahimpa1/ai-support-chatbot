import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError, chatApi, type ActionRequest, type Chat, type Offer, type Order, type OrderAction, type RefundReason } from "../api";
import { MapPin, Package, PackageCheck, PackageX, ShieldCheck, Truck, type LucideIcon } from "lucide-react";
import { money, REASONS } from "../format";
import { demo } from "../runtime";
import { Loading } from "../ui";
import { AddressFields } from "../workspace/AddressFields";

type Step =
  | { at: "loading" }
  | { at: "identify" }
  | { at: "code"; id: string; sentTo: string; demo?: string | null }
  | { at: "orders"; orders: Order[] }
  | { at: "form"; order: Order; kind: "refund" | "change_address"; orders: Order[] }
  | { at: "confirm"; quote: OrderAction; order: Order; orders: Order[] }
  | { at: "done"; action: OrderAction };

/** Verify, pick an order, see the exact outcome, confirm. The server decides at every step. */
export default function SelfService({ chat, offer, onClose }: { chat: Chat; offer: Offer; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ at: "loading" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const showOrders = useCallback(async () => {
    try {
      setStep({ at: "orders", orders: await chatApi.orders(chat) });
    } catch (e) {
      setStep({ at: "identify" });
      if (!(e instanceof ApiError && e.status === 403)) setError((e as Error).message);
    }
  }, [chat]);
  useEffect(() => {
    showOrders();
  }, [showOrders]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
      // The identity check runs out after a while. Then only confirming again gets further.
      if (step.at !== "identify" && step.at !== "code") {
        await chatApi.orders(chat).catch((why) => {
          if (!(why instanceof ApiError && why.status === 403)) return;
          setStep({ at: "identify" });
          setError("It's been a while. Please confirm it's you again.");
        });
      }
    }
    setBusy(false);
  }

  const values = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
  };
  const quote = (order: Order, orders: Order[], body: Omit<ActionRequest, "order_id">) =>
    run(async () => setStep({ at: "confirm", order, orders, quote: await chatApi.quote(chat, { order_id: order.id, ...body }) }));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-well p-4 text-sm">
      {step.at === "loading" && <Loading />}

      {step.at === "identify" && (
        <form
          className="card space-y-4 p-5"
          onSubmit={(e) => {
            const v = values(e);
            run(async () => {
              const res = await chatApi.verify(chat, v.order, v.email);
              setStep({ at: "code", id: res.verification_id, sentTo: res.sent_to, demo: res.demo_code });
            });
          }}
        >
          <span className="grid h-11 w-11 place-items-center rounded-2xl bg-soft text-accent-ink"><ShieldCheck size={22} aria-hidden="true" /></span>
          <h2 className="text-lg">Confirm it's you</h2>
          <label className="label">
            Order number
            <input name="order" required autoFocus placeholder="FW-10235" pattern="\s*[Ff][Ww]-?\s?\d{5}\s*" title="Looks like FW-10235" className="field" />
          </label>
          <label className="label">
            Email used for the order
            <input name="email" type="email" required autoComplete="email" placeholder="sam@example.com" className="field" />
          </label>
          <button className="btn btn-primary w-full" disabled={busy}>Send me a code</button>
        </form>
      )}

      {step.at === "code" && (
        <form
          className="card space-y-4 p-5"
          onSubmit={(e) => {
            const v = values(e);
            run(async () => {
              await chatApi.verifyConfirm(chat, step.id, v.code);
              await showOrders();
            });
          }}
        >
          <h2 className="text-lg">Enter the code</h2>
          <p>If the details match, a 6-digit code is on its way to {step.sentTo}.</p>
          {step.demo && (
            <p className="rounded-xl bg-warn-soft px-3 py-2 text-warn">Demo, no email is sent. Your code is <strong className="tabular-nums">{step.demo}</strong></p>
          )}
          <label className="label">
            Code
            <input name="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} title="6 digits" className="field text-center text-lg tracking-[0.3em] tabular-nums" />
          </label>
          <button className="btn btn-primary w-full" disabled={busy}>Continue</button>
          <button type="button" className="btn btn-quiet w-full" onClick={() => (setError(null), setStep({ at: "identify" }))}>Use other details</button>
        </form>
      )}

      {step.at === "orders" && (
        <ul className="space-y-3">
          {step.orders.map((o) => (
            <OrderCard key={o.id} order={o} offer={offer} busy={busy}
              onCancel={() => quote(o, step.orders, { kind: "cancel_order" })}
              onForm={(kind) => setStep({ at: "form", order: o, kind, orders: step.orders })} />
          ))}
        </ul>
      )}

      {step.at === "form" && (
        <Form
          order={step.order}
          kind={step.kind}
          reason={offer.reason}
          busy={busy}
          onBack={() => (setError(null), setStep({ at: "orders", orders: step.orders }))}
          onSubmit={(body) => quote(step.order, step.orders, body)}
        />
      )}

      {step.at === "confirm" && (
        <div className="card space-y-4 p-5">
          <h2 className="text-lg">
            {{ cancel_order: `Cancel ${step.order.id}?`, change_address: "Ship to this address?", refund: `Refund ${money(step.quote.amount)}?` }[step.quote.kind]}
          </h2>
          <p>
            {step.quote.kind === "change_address" && step.quote.address_line}
            {step.quote.kind === "cancel_order" && `${money(step.quote.amount)} goes back to your original payment method.`}
            {step.quote.kind === "refund" &&
              (step.quote.needs_approval ? "A person checks refunds of this size. You get the answer in this chat." : "The money goes back to your original payment method in 5-10 business days.")}
          </p>
          <div className="flex gap-2">
            <button className="btn btn-primary flex-1" disabled={busy} onClick={() => run(async () => setStep({ at: "done", action: await chatApi.confirm(chat, step.quote.id) }))}>
              {step.quote.needs_approval ? "Send request" : { cancel_order: "Cancel order", change_address: "Change address", refund: "Get refund" }[step.quote.kind]}
            </button>
            <button className="btn" onClick={() => (setError(null), setStep({ at: "orders", orders: step.orders }))}>Back</button>
          </div>
        </div>
      )}

      {step.at === "done" && (
        <div className="card space-y-4 p-5">
          <h2 className="text-lg">
            {step.action.state === "pending" ? "Request sent" : { cancel_order: "Order cancelled", change_address: "Address changed", refund: `${money(step.action.amount)} refunded` }[step.action.kind]}
          </h2>
          {step.action.state === "pending" ? <p>Someone from the team will answer in this chat.</p> : !demo && <p>We sent you a confirmation by email.</p>}
          <button className="btn btn-primary w-full" onClick={onClose}>Back to the chat</button>
        </div>
      )}

      {error && <p role="alert" className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-bad">{error}</p>}
    </div>
  );
}

const LOOK: Record<string, [LucideIcon, string]> = {
  Processing: [Package, "badge-warn"],
  Shipped: [Truck, "badge-accent"],
  "Out for delivery": [Truck, "badge-accent"],
  Delivered: [PackageCheck, "badge-good"],
  Cancelled: [PackageX, ""],
};

function OrderCard({ order: o, offer, busy, onCancel, onForm }: {
  order: Order;
  offer: Offer;
  busy: boolean;
  onCancel: () => void;
  onForm: (kind: "refund" | "change_address") => void;
}) {
  const [Icon, tone] = LOOK[o.status] ?? LOOK.Processing;
  const can = (kind: string) => o.options.some((x) => x.kind === kind && x.allowed);
  const wanted = o.options.find((x) => x.kind === offer.kind && (!offer.reason || x.reason === offer.reason || (offer.reason === "missing" && x.reason === "damaged")));
  const primary = (kind: string) => `btn btn-sm ${offer.kind === kind ? "btn-primary" : ""}`;
  return (
    <li className="card p-4">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-soft text-accent-ink"><Icon size={20} aria-hidden="true" /></span>
        <div className="mr-auto">
          <p className="font-semibold">{o.id}</p>
          <p className="text-xs text-muted tabular-nums">{money(o.total)}{o.refunded > 0 && `, ${money(o.refunded)} refunded`}</p>
        </div>
        <span className={`badge ${tone}`}>{o.status}</span>
      </div>
      <p className="mt-3">{o.items.map((i) => i.name).join(", ")}</p>
      {o.tracking && <p className="mt-1 flex items-start gap-2 text-muted"><Truck size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> <span className="min-w-0 break-all">{o.carrier} {o.tracking}</span></p>}
      {["Processing", "Shipped", "Out for delivery"].includes(o.status) && <p className="mt-1 flex items-start gap-2 text-muted"><MapPin size={16} className="mt-0.5 shrink-0" aria-hidden="true" /> {o.address_line}</p>}
      {(can("cancel_order") || can("change_address") || can("refund")) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {can("refund") && <button className={primary("refund")} onClick={() => onForm("refund")}>Refund</button>}
          {can("change_address") && <button className={primary("change_address")} onClick={() => onForm("change_address")}>Change address</button>}
          {can("cancel_order") && <button className={primary("cancel_order")} disabled={busy} onClick={onCancel}>Cancel order</button>}
        </div>
      )}
      {wanted && !wanted.allowed && !can(offer.kind) && wanted.why_not && <p className="mt-2 text-muted">{wanted.why_not}</p>}
    </li>
  );
}

function Form({ order, kind, reason: asked, busy, onBack, onSubmit }: {
  order: Order;
  kind: "refund" | "change_address";
  reason: RefundReason | null;
  busy: boolean;
  onBack: () => void;
  onSubmit: (body: Omit<ActionRequest, "order_id">) => void;
}) {
  const twice = order.options.some((o) => o.reason === "duplicate_charge" && o.allowed);
  const byItem = order.options.some((o) => o.reason === "damaged" && o.allowed);
  const reasons = [...(byItem ? (["damaged", "missing"] as const) : []), ...(twice ? (["duplicate_charge"] as const) : [])];
  const [reason, setReason] = useState<RefundReason>(asked && (reasons as RefundReason[]).includes(asked) ? asked : reasons[0]);
  const [items, setItems] = useState<number[]>(order.items.length === 1 ? [0] : []);
  const [address, setAddress] = useState(order.address);
  return (
    <form
      className="card space-y-4 p-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(kind === "refund" ? { kind, reason, items: reason === "duplicate_charge" ? [] : items } : { kind, address });
      }}
    >
      <h2 className="text-lg">{kind === "refund" ? "What went wrong?" : "New address"}</h2>
      {kind === "change_address" ? (
        <AddressFields value={address} onChange={setAddress} />
      ) : (
        <>
          <fieldset className="space-y-2">
            <legend className="sr-only">Reason</legend>
            {reasons.map((r) => (
              <label key={r} className="flex min-h-11 items-center gap-3 rounded-xl border border-line px-3 has-checked:border-accent/40 has-checked:bg-soft">
                <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} /> {REASONS[r]}
              </label>
            ))}
          </fieldset>
          {reason !== "duplicate_charge" && (
            <fieldset className="space-y-2">
              <legend className="mb-1 font-medium">Which items?</legend>
              {order.items.map((item, i) => (
                <label key={i} className="flex min-h-11 items-center gap-3 rounded-xl border border-line px-3 has-checked:border-accent/40 has-checked:bg-soft">
                  <input type="checkbox" checked={items.includes(i)} onChange={() => setItems((all) => (all.includes(i) ? all.filter((x) => x !== i) : [...all, i]))} />
                  <span className="flex-1">{item.name}</span>
                  <span className="tabular-nums">{money(item.price)}</span>
                </label>
              ))}
            </fieldset>
          )}
        </>
      )}
      <div className="flex gap-2">
        <button className="btn btn-primary flex-1" disabled={busy || (kind === "refund" && reason !== "duplicate_charge" && !items.length)}>Continue</button>
        <button type="button" className="btn" onClick={onBack}>Back</button>
      </div>
    </form>
  );
}
