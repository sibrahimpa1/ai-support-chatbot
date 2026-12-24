/** Identity checks and order actions: policy.py, orders.py and actions.py. The same checks run when an
 *  action is quoted and again in the transaction that executes it. */
import { DAY, HOUR, iso, MINUTE, parse } from "./clock";
import { data, type Limits } from "./data";
import { digest, fixed, strip } from "./python";
import { conflict, desc, refused, type ActionRow, type Conversation, type OrderRow, type Staff, type Store } from "./store";

type Kind = "cancel_order" | "change_address" | "refund";
type Actor = "customer" | "agent" | "lead";
type Params = ActionRow["params"];
type Decision = ActionRow["decision"];
export type Order = OrderRow & { paid: number; total: number };

const RULES = data.actions;
const add = (a: number, b: number) => a + b;
export const money = (cents: number) => `$${fixed(cents / 100, 2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
const same = (a: unknown, b: unknown) => a === b || (!!a && !!b && typeof a === "object" && typeof b === "object"
  && Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => v === (b as Record<string, unknown>)[k]));

interface Facts {
  limits: Limits; now: number; verified: boolean; actor: Actor; refunded30d: number; pending: number; claimed: Set<number>; duplicateClaimed: boolean;
}

/** What may be done to an order, by whom, and why. */
export function evaluate(kind: Kind, order: Order, params: Params, f: Facts): Decision {
  const { limits, now, verified, actor } = f;
  const rules: Decision["rules"] = [];
  const rule = (label: string, ok: boolean, detail: string, blocks = true) => rules.push({ label, ok, detail, blocks });
  const identity = () => rule("Customer identity", verified, verified ? "Verified with a one-time code" : "Customer has not verified who they are");
  const moved = order.address_changed_at !== null;
  let amount = 0;
  let total = 0; // Refunds on this order, with this one.

  if (kind !== "refund") {
    const age = (now - parse(order.placed_at)) / MINUTE;
    const window = limits.change_window_minutes;
    identity();
    rule("Not packed yet", order.status === "Processing", order.status === "Processing" ? "Order is still processing" : `Order is already ${order.status.toLowerCase()}`);
    rule(`Within ${window} minutes`, age <= window,
      age <= window ? `Placed ${Math.trunc(age)} minutes ago` : `Changes are possible for ${window} minutes after ordering`,
      actor === "customer"); // A person may still catch a late change before the parcel is packed.
    if (kind === "cancel_order") amount = order.paid - order.refunded;
    else {
      const unchanged = same(params.address, order.address);
      rule("New address", !unchanged, unchanged ? "This is already the address" : "Differs from the current address");
      rule("First address change", !moved, moved ? "Address was already changed once" : "Address was not changed before", false);
    }
  } else {
    const charged = order.paid - order.refunded - f.pending;
    const spent = order.refunded + f.pending;
    if (params.reason === "duplicate_charge") {
      const extra = order.paid - order.total;
      const twice = order.payments.length > 1 && extra > 0;
      amount = twice ? extra : 0;
      rule("Charged more than once", twice, twice ? `${order.payments.length} charges of ${money(order.payments[0])}` : "Only one charge was made for this order");
      rule("First claim", !f.duplicateClaimed, f.duplicateClaimed ? "The extra charge was already handled" : "Not claimed before");
    } else if (params.reason === "goodwill") {
      amount = params.amount ?? 0;
      rule("Staff only", actor !== "customer", "Goodwill credits are given by the team");
      rule("Amount", amount > 0, money(amount));
    } else {
      const chosen = [...new Set(params.items ?? [])].sort((a, b) => a - b);
      const valid = chosen.length > 0 && chosen.every((i) => i >= 0 && i < order.items.length);
      amount = valid ? chosen.map((i) => order.items[i].price).reduce(add, 0) : 0;
      rule("Items", valid, valid ? `${chosen.length} selected` : "Choose at least one item");
      const again = chosen.filter((i) => f.claimed.has(i));
      rule("First claim", !again.length, again.length ? `${order.items[again[0]].name} was already refunded or is being reviewed` : "Not claimed before");
      const delivered = order.status === "Delivered" && order.delivered_at !== null;
      rule("Delivered", delivered, delivered ? "Order was delivered" : `Order is ${order.status.toLowerCase()}`);
      if (delivered) {
        const days = Math.floor((now - parse(order.delivered_at!)) / DAY);
        const allowed = order.rewards ? limits.claim_days_rewards : limits.claim_days;
        rule(`Within ${allowed} days`, days <= allowed, `Delivered ${days} days ago`, actor === "customer");
      }
    }
    rule("Not refunded already", 0 < amount && amount <= charged, charged > 0 ? `${money(charged)} can still be refunded` : "Nothing left to refund");
    total = spent + amount;
    if (actor === "customer") {
      identity();
      rule(`Up to ${money(limits.auto_refund)}`, amount <= limits.auto_refund, money(amount), false);
      const month = f.refunded30d + f.pending + amount;
      rule(`Up to ${money(limits.auto_refund_30d)} in 30 days`, month <= limits.auto_refund_30d, `${money(month)} with this one`, false);
      rule("No recent address change", !moved, moved ? "Address was changed on this order" : "Address unchanged", false);
    } else if (actor === "agent") {
      // Counted per order, so a large refund cannot be split into small ones.
      rule(`Up to ${money(limits.agent_refund)}`, total <= limits.agent_refund, spent ? `${money(total)} with this one` : money(amount), false);
    }
  }
  if (rules.some((r) => r.blocks && !r.ok)) return { outcome: "denied", amount, approver: null, rules };
  if (rules.every((r) => r.ok) || actor === "lead" || (actor === "agent" && kind !== "refund")) return { outcome: "auto", amount, approver: null, rules };
  return { outcome: "approval", amount, approver: Math.max(amount, total) > limits.agent_refund ? "lead" : "agent", rules };
}
const refusal = (d: Decision) => d.rules.find((r) => r.blocks && !r.ok)?.detail;

export function describe(a: Pick<ActionRow, "kind" | "amount" | "order_id">): string {
  if (a.kind === "refund") return `Refund of ${money(a.amount)} for ${a.order_id}`;
  return a.kind === "cancel_order" ? `Cancellation of ${a.order_id}` : `Address change for ${a.order_id}`;
}

export class Orders {
  constructor(private store: Store) {}

  load() {
    const now = this.store.now();
    const ago = (minutes: number | undefined) => (minutes === undefined ? null : iso(now - minutes * MINUTE));
    for (const o of data.orders) {
      this.store.put("orders", o.id, {
        id: o.id, customer: o.customer, email: o.email, status: o.status, items: o.items, address: o.address, payments: o.payments, refunded: 0,
        rewards: Number(o.rewards ?? false), carrier: o.carrier ?? null, tracking: o.tracking ?? null, eta: o.eta ?? null,
        placed_at: ago(o.placed_minutes_ago)!, delivered_at: ago(o.delivered_minutes_ago), address_changed_at: null, version: 1,
      });
    }
  }
  get(id: string): Order | undefined {
    const row = this.store.get("orders", id);
    return row && { ...row, paid: row.payments.reduce(add, 0), total: row.items.map((i) => i.price).reduce(add, 0) };
  }
  forEmail = (email: string) => this.store.all("orders").filter((o) => o.email === email.toLowerCase())
    .sort((a, b) => desc(a.placed_at, b.placed_at)).map((o) => this.get(o.id)!);
  private update(order: Order, fields: Partial<OrderRow>) {
    if (this.store.get("orders", order.id)!.version !== order.version) throw conflict("The order changed in the meantime");
    this.store.patch("orders", order.id, { ...fields, version: order.version + 1 });
  }

  limits = (): Limits => this.store.get("settings", "limits") ?? data.limits;
  setLimits = (limits: Limits) => this.store.put("settings", "limits", limits);

  // Identity ------------------------------------------------------------------------

  verifiedEmail = (conv: Conversation) => (conv.verified_until && parse(conv.verified_until) > this.store.now() ? conv.verified_email : null);

  /** Issues a code if order and address belong together. The answer looks the same if not. */
  startVerification(convId: string, orderId: string, address: string) {
    const { store } = this;
    const email = strip(address).toLowerCase();
    const asked = digest(email);
    return store.tx(() => {
      const since = iso(store.now() - HOUR);
      if (store.all("verifications").filter((v) => v.order_id === orderId && v.asked === asked && v.created_at > since).length >= RULES.sendsPerOrder)
        throw refused("Too many codes were requested for this order. Try again in an hour.");
      const matches = this.get(orderId)?.email === email;
      const code = String(store.machine.below(1e6)).padStart(6, "0");
      const id = store.machine.hex(8);
      store.put("verifications", id, {
        id, conversation_id: convId, order_id: orderId, email: matches ? email : null, asked, code_hash: digest(id + code), attempts: 0, used: false, created_at: store.stamp(),
      });
      if (matches) store.mail(email, "Your Fernway support code");
      const [name, domain] = [email.slice(0, email.indexOf("@")), email.slice(email.indexOf("@") + 1)];
      // There is no mail server here, so the code is shown on screen instead.
      return { verification_id: id, sent_to: `${name.slice(0, 1)}••••@${domain}`, expires_minutes: RULES.codeMinutes, demo_code: matches ? code : null };
    });
  }

  confirmVerification(convId: string, id: string, code: string) {
    const { store } = this;
    const failure = store.tx((): string | null => {
      const v = store.get("verifications", id);
      const gone = "This code is no longer valid. Request a new one.";
      if (!v || v.conversation_id !== convId || v.used || v.attempts >= RULES.codeAttempts || store.now() - parse(v.created_at) > RULES.codeMinutes * MINUTE) return gone;
      const good = v.code_hash === digest(id + code) && v.email !== null;
      store.patch("verifications", id, { attempts: v.attempts + 1, used: good });
      if (!good) {
        const left = RULES.codeAttempts - v.attempts - 1;
        return left ? `That code does not match. ${left} ${left === 1 ? "try" : "tries"} left.` : gone;
      }
      const { customer } = this.get(v.order_id)!;
      store.updateConversation(convId, {
        verified_email: v.email, customer_email: v.email, customer_name: customer, verified_until: iso(store.now() + RULES.verifiedMinutes * MINUTE),
      });
      store.addMessage(convId, "system", "Identity verified.");
      store.log(customer, "identity.verified", v.order_id);
      return null;
    });
    // Thrown outside the transaction, so the failed attempt stays counted.
    if (failure) throw refused(failure);
  }

  // Decisions -------------------------------------------------------------------------

  private refunds = (skip: string | null) => this.store.all("actions").filter((a) => a.kind === "refund" && a.id !== skip);
  private claimed(orderId: string, skip: string | null) {
    const open = this.refunds(skip).filter((a) => a.order_id === orderId && (a.state === "pending" || a.state === "executed"));
    return {
      items: new Set(open.filter((a) => a.params.reason === "damaged" || a.params.reason === "missing").flatMap((a) => a.params.items ?? [])),
      duplicate: open.some((a) => a.params.reason === "duplicate_charge"),
    };
  }
  evaluate(conv: Conversation, order: Order, kind: Kind, params: Params, actor: Actor, skip: string | null = null): Decision {
    const since = iso(this.store.now() - 30 * DAY);
    const claims = this.claimed(order.id, skip);
    return evaluate(kind, order, params, {
      limits: this.limits(), now: this.store.now(), actor, verified: this.verifiedEmail(conv) === order.email,
      refunded30d: this.refunds(null).filter((a) => a.email === order.email && a.state === "executed" && a.executed_at! > since).map((a) => a.amount).reduce(add, 0),
      pending: this.refunds(skip).filter((a) => a.order_id === order.id && a.state === "pending").map((a) => a.amount).reduce(add, 0),
      claimed: claims.items, duplicateClaimed: claims.duplicate,
    });
  }
  /** Which actions an order allows right now, and why not for the rest. */
  options(conv: Conversation, order: Order, actor: Actor) {
    const claimed = this.claimed(order.id, null).items;
    const free = order.items.map((_, i) => i).filter((i) => !claimed.has(i));
    const tries: [Kind, Params][] = [
      ["cancel_order", {}], ["change_address", {}], ["refund", { reason: "damaged", items: free.length ? free : [0] }], ["refund", { reason: "duplicate_charge" }],
    ];
    return tries.map(([kind, params]) => {
      const d = this.evaluate(conv, order, kind, params, actor);
      return { kind, reason: params.reason ?? null, allowed: d.outcome !== "denied", why_not: refusal(d) ?? null };
    });
  }

  // Requests ----------------------------------------------------------------------------

  action(id: string): ActionRow {
    const row = this.store.get("actions", id);
    if (!row) throw refused("This request does not exist");
    return row;
  }
  forConversation = (convId: string) => this.store.all("actions")
    .filter((a) => a.conversation_id === convId && a.state !== "quoted" && a.state !== "expired").sort((a, b) => desc(a.created_at, b.created_at));

  sent = (convId: string, staffId: number, clientId: string) => this.store.all("actions")
    .find((a) => a.conversation_id === convId && a.requested_by_id === staffId && a.client_id === clientId);
  /** Requests of a chat that a person still has to decide. */
  waiting = (convId: string) => this.store.all("actions").filter((a) => a.conversation_id === convId && a.state === "pending");

  quote(conv: Conversation, orderId: string, kind: Kind, params: Params, staff: Staff | null = null, client_id: string | null = null): ActionRow {
    const order = this.get(orderId);
    if (!order || (!staff && this.verifiedEmail(conv) !== order.email)) throw refused("Verify the order first");
    const decision = this.evaluate(conv, order, kind, params, staff?.role ?? "customer");
    if (decision.outcome === "denied") throw refused(refusal(decision) ?? "Not possible for this order");
    const id = this.store.machine.hex(8);
    this.store.put("actions", id, {
      id, at: this.store.all("actions").length + 1, conversation_id: conv.id, order_id: orderId, email: order.email, kind, params, amount: decision.amount,
      state: "quoted", decision, requested_by: staff?.name ?? "customer", requested_by_id: staff?.id ?? null, decided_by: null, note: null, before: null,
      created_at: this.store.stamp(), executed_at: null, position: null, client_id,
    });
    return this.action(id);
  }

  /** Runs the action or files it for approval. Confirming twice changes nothing. */
  confirm(conv: Conversation, id: string, staff: Staff | null = null): ActionRow {
    const { store } = this;
    return store.tx(() => {
      const action = this.action(id);
      if (action.conversation_id !== conv.id || action.requested_by_id !== (staff?.id ?? null)) throw refused("This request does not exist");
      if (action.state !== "quoted") return action;
      if (store.now() - parse(action.created_at) > RULES.quoteMinutes * MINUTE) throw refused("This offer expired. Start again.");
      const order = this.get(action.order_id)!;
      const decision = this.evaluate(conv, order, action.kind as Kind, action.params, staff?.role ?? "customer");
      if (decision.outcome === "denied" || decision.amount !== action.amount) throw refused(refusal(decision) ?? "The order changed. Start again.");
      if (decision.outcome === "auto") return this.execute(action, order, decision, staff?.name ?? "policy");
      store.patch("actions", id, { state: "pending", decision });
      store.addMessage(conv.id, "system", `${describe(action)} is waiting for approval.`, { meta: { action_id: id } });
      store.log(action.requested_by, "action.requested", order.id, describe(action));
      return this.action(id);
    });
  }

  decide(id: string, staff: Staff, approve: boolean, note: string): ActionRow {
    const { store } = this;
    return store.tx(() => {
      const action = this.action(id);
      if (action.state !== "pending") throw conflict(`Already ${action.state}`);
      if (action.requested_by_id === staff.id) throw refused("Someone else has to approve your own request");
      if (action.decision.approver === "lead" && staff.role !== "lead") throw refused("Only a team lead can decide this");
      if (!approve) {
        store.patch("actions", id, { state: "declined", decided_by: staff.name, note });
        store.addMessage(action.conversation_id, "system", `${describe(action)} was declined.${note && ` ${note}`}`);
        store.log(staff.name, "action.declined", action.order_id, describe(action));
        return this.action(id);
      }
      const order = this.get(action.order_id)!;
      // Other refunds may have gone through since the request was made.
      if (staff.role !== "lead" && action.kind === "refund" && order.refunded + action.amount > this.limits().agent_refund) throw refused("Only a team lead can decide this");
      const conv = store.get("conversations", action.conversation_id)!;
      // The person decides on limits and timing. Hard facts still have to hold. Identity was proven with the request.
      const decision = this.evaluate(conv, order, action.kind as Kind, action.params, "lead", id);
      const blocked = decision.rules.find((r) => r.blocks && !r.ok && r.label !== "Customer identity");
      if (blocked || decision.amount !== action.amount) throw refused(blocked?.detail ?? "The order changed since the request");
      return this.execute(action, order, null, staff.name);
    });
  }

  reverse(id: string, staff: Staff): ActionRow {
    const { store } = this;
    return store.tx(() => {
      const action = this.action(id);
      if (action.state !== "executed" || !action.before) throw refused("This cannot be undone");
      const order = this.get(action.order_id)!;
      const later = store.all("actions").some((a) => a.order_id === order.id && a.state === "executed" && a.position! > action.position!);
      if (order.status !== (action.kind === "cancel_order" ? "Cancelled" : "Processing") || later) throw refused("The order moved on, so this cannot be undone");
      this.update(order, action.before);
      store.patch("actions", id, { state: "reversed", decided_by: staff.name });
      store.addMessage(action.conversation_id, "system", `${describe(action)} was undone.`);
      store.log(staff.name, "action.reversed", order.id, describe(action));
      return this.action(id);
    });
  }

  private execute(action: ActionRow, order: Order, decision: Decision | null, by: string): ActionRow {
    const { store } = this;
    let before: ActionRow["before"] = null;
    if (action.kind === "cancel_order") {
      before = { status: order.status, eta: order.eta, refunded: order.refunded };
      this.update(order, { status: "Cancelled", eta: null, refunded: order.paid });
    } else if (action.kind === "change_address") {
      before = { address: order.address, address_changed_at: order.address_changed_at };
      this.update(order, { address: action.params.address!, address_changed_at: store.stamp() });
    } else this.update(order, { refunded: order.refunded + action.amount });
    // Quotes are often confirmed in another order than they were made, and undo needs the real one.
    const position = Math.max(...store.all("actions").map((a) => a.position ?? a.at)) + 1;
    store.patch("actions", action.id, { state: "executed", position, executed_at: store.stamp(), decided_by: by, before, ...(decision && { decision }) });
    store.mail(order.email, `${describe(action)}: done`);
    store.addMessage(action.conversation_id, "system", `${describe(action)} is done.`, { meta: { action_id: action.id } });
    store.log(by, "action.executed", order.id, describe(action));
    return this.action(action.id);
  }
}
