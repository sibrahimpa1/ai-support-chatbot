import { Check, Minus, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type ActionKind, type ActionRequest, type Decision, type Order, type OrderAction, type RefundReason, type Rule } from "../api";
import { money, REASONS } from "../format";
import { Dialog } from "../ui";
import { AddressFields } from "./AddressFields";

const TITLE = { refund: "Refund", change_address: "Change address", cancel_order: "Cancel order" };

/** Every policy rule with its result: met, needs a person, or not possible. */
export function Rules({ rules }: { rules: Rule[] }) {
  return (
    <ul className="mt-3 space-y-1.5">
      {rules.map((r) => (
        <li key={r.label} className="flex gap-2">
          <span className={`mt-0.5 ${r.ok ? "text-good" : r.blocks ? "text-late" : "text-soon"}`}>
            {r.ok ? <Check size={14} aria-label="Met" /> : r.blocks ? <X size={14} aria-label="Not possible" /> : <Minus size={14} aria-label="Needs approval" />}
          </span>
          <span>
            {r.label} {(!r.ok || /\d/.test(r.detail)) && r.detail !== r.label && <span className="text-muted">{r.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ActionDialog({ ticketId, order, kind, onClose, onDone }: {
  ticketId: number;
  order: Order;
  kind: ActionKind;
  onClose: () => void;
  onDone: (a: OrderAction) => void;
}) {
  const twice = order.options.find((o) => o.reason === "duplicate_charge")?.allowed;
  const [reason, setReason] = useState<RefundReason>(twice ? "duplicate_charge" : "damaged");
  const [items, setItems] = useState<number[]>(order.items.length === 1 ? [0] : []);
  const [amount, setAmount] = useState("10.00");
  const [address, setAddress] = useState(order.address);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cents = Math.round(Number(amount) * 100);
  const byItem = reason === "damaged" || reason === "missing";
  const body: ActionRequest = {
    order_id: order.id,
    kind,
    ...(kind === "refund" && { reason, items: byItem ? items : [], ...(reason === "goodwill" && cents > 0 && { amount: cents }) }),
    ...(kind === "change_address" && { address }),
  };
  const key = JSON.stringify(body);

  // The server's policy is asked on every change, so the button always says what will happen.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        api.preview(ticketId, JSON.parse(key)).then(
          (d) => live && (setDecision(d), setError(null)),
          (e: Error) => live && (setDecision(null), setError(e.message)),
        ),
      200,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ticketId, key]);

  async function submit() {
    setBusy(true);
    try {
      onDone(await api.act(ticketId, body));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const label =
    decision?.outcome === "approval" ? `Ask for approval${kind === "refund" ? ` of ${money(decision.amount)}` : ""}`
    : kind === "refund" && decision ? `Refund ${money(decision.amount)}`
    : TITLE[kind];

  return (
    <Dialog title={`${TITLE[kind]}, ${order.id}`} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {kind === "refund" && (
          <>
            <label className="block font-medium">
              Reason
              <select className="field mt-1 block w-full" value={reason} onChange={(e) => setReason(e.target.value as RefundReason)}>
                {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            {byItem && (
              <fieldset>
                <legend className="mb-1 font-medium">Items</legend>
                {order.items.map((item, i) => (
                  <label key={i} className="flex items-center gap-2 py-1">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-pine"
                      checked={items.includes(i)}
                      onChange={() => setItems((all) => (all.includes(i) ? all.filter((x) => x !== i) : [...all, i]))}
                    />
                    <span className="flex-1">{item.name}</span>
                    <span className="tabular-nums">{money(item.price)}</span>
                  </label>
                ))}
              </fieldset>
            )}
            {reason === "goodwill" && (
              <label className="block font-medium">
                Amount in dollars
                <input className="field mt-1 block w-32 tabular-nums" inputMode="decimal" pattern="\d+(\.\d{1,2})?" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
            )}
          </>
        )}
        {kind === "change_address" && <AddressFields value={address} onChange={setAddress} />}
        {decision && <Rules rules={decision.rules} />}
        {error && <p role="alert" className="text-late">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button className="btn btn-primary" disabled={busy || !decision || decision.outcome === "denied"}>{label}</button>
        </div>
      </form>
    </Dialog>
  );
}
