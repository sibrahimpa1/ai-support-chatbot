/** The API of main.py: the same addresses, checks, roles and status codes. */
import { HOUR, iso, state } from "./clock";
import { data, type Address, type Limits } from "./data";
import { Engine } from "./engine";
import { orderIds } from "./language";
import { describe, type Order } from "./orders";
import { chars, regex, round, strip } from "./python";
import { report } from "./report";
import { seed } from "./seed";
import { asc, conflict, desc, HttpError, missing, refused, Store, type ActionRow, type Conversation, type Machine, type Message, type Staff, type Ticket, type TicketRow } from "./store";

type Body = Record<string, unknown>;
interface Call { params: string[]; query: URLSearchParams; body: Body; token: string | null }
type Handler = (call: Call) => unknown;
class Invalid extends Error {}

// Reading a request --------------------------------------------------------------------

const present = (v: unknown) => v !== undefined && v !== null;
function text(b: Body, key: string, max: number, min = 1): string {
  const value = b[key];
  if (typeof value !== "string") throw new Invalid(key);
  const clean = strip(value);
  if (chars(clean) < min || chars(clean) > max) throw new Invalid(key);
  return clean;
}
/** Free text that may be empty or left out, and is not trimmed. */
function loose(b: Body, key: string, max: number, fallback = ""): string {
  const value = b[key] === undefined ? fallback : b[key];
  if (typeof value !== "string" || chars(value) > max) throw new Invalid(key);
  return value;
}
function whole(b: Body, key: string, min = -Infinity, max = Infinity): number {
  const value = b[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw new Invalid(key);
  return value;
}
function oneOf<T extends string>(b: Body, key: string, options: readonly T[]): T {
  if (!options.includes(b[key] as T)) throw new Invalid(key);
  return b[key] as T;
}
function matching(b: Body, key: string, pattern: RegExp, max = Infinity): string {
  const value = b[key];
  if (typeof value !== "string" || chars(value) > max || !pattern.test(value)) throw new Invalid(key);
  return value;
}
function yes(b: Body, key: string, fallback?: boolean): boolean {
  const value = b[key] === undefined ? fallback : b[key];
  if (typeof value !== "boolean") throw new Invalid(key);
  return value;
}
function list<T>(b: Body, key: string, max: number, item: (row: Body, key: string) => T): T[] {
  const value = b[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw new Invalid(key);
  return value.map((v) => item({ v }, "v"));
}
const maybe = <T>(b: Body, key: string, read: () => T): T | null => (present(b[key]) ? read() : null);

const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
const ORDER_NUMBER = regex("^\\s*[Ff][Ww]-?\\s?\\d{5}\\s*$");
const EMAIL = /^\s*[^@\s]+@[^@\s]+\s*$/;
const CLIENT_ID = /^[A-Za-z0-9-]{8,64}$/;
const clientId = (b: Body) => maybe(b, "client_id", () => matching(b, "client_id", CLIENT_ID));
const firstName = (name: string | null) => (name ?? "").split(" ")[0] || null;

function orderAction(b: Body) {
  const order_id = loose({ order_id: b.order_id ?? 0 }, "order_id", 20);
  const kind = oneOf(b, "kind", ["cancel_order", "change_address", "refund"] as const);
  const reason = maybe(b, "reason", () => oneOf(b, "reason", ["damaged", "missing", "duplicate_charge", "goodwill"] as const));
  const items = list(b, "items", 50, whole);
  const amount = maybe(b, "amount", () => whole(b, "amount", 1, 1_000_000));
  const address = maybe(b, "address", (): Address => {
    if (typeof b.address !== "object") throw new Invalid("address");
    const a = b.address as Body;
    const postcode = matching({ postcode: strip(String(a.postcode ?? "")) }, "postcode", /^[A-Za-z0-9 -]{3,10}$/);
    return { line1: text(a, "line1", 80), city: text(a, "city", 80), region: text(a, "region", 80), postcode };
  });
  // Read when the request is acted on, like the server: a bad order comes first.
  const params = (): ActionRow["params"] => {
    if (kind === "refund") {
      if (!reason) throw refused("Choose a reason");
      return { reason, items, ...(reason === "goodwill" && { amount }) };
    }
    if (kind === "cancel_order") return {};
    if (!address) throw refused("Enter the new address");
    return { address };
  };
  return { order_id, kind, params, client: clientId(b) };
}

/** Sliding window per key. */
class Limiter {
  private hits = new Map<string, number[]>();
  constructor(private store: Store) {}
  allow(key: string, calls: number, seconds: number) {
    const now = this.store.machine.ms() / 1000;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - seconds);
    this.hits.set(key, recent);
    if (recent.length >= calls) throw new HttpError(429, "Too many requests. Try again shortly.");
    recent.push(now);
  }
}

export interface Reply { status: number; body: unknown }

/** The whole server for one browser. `sample` fills it with the demo month. */
export class Server {
  readonly store: Store;
  readonly engine: Engine;
  private limiter: Limiter;
  private routes: { method: string; path: RegExp; run: Handler }[] = [];

  constructor(machine: Machine, sample = true) {
    this.store = new Store(machine);
    this.engine = new Engine(this.store);
    this.limiter = new Limiter(this.store);
    this.engine.orders.load();
    seed(this.engine, sample);
    this.store.seal();
    this.customerRoutes();
    this.staffRoutes();
    this.teamRoutes();
    this.knowledgeRoutes();
  }

  call(method: string, address: string, body: unknown = {}, token: string | null = null): Reply {
    const url = new URL(address, "http://demo");
    for (const route of this.routes) {
      const found = route.method === method && route.path.exec(url.pathname);
      if (!found) continue;
      try {
        const reply = route.run({ params: found.slice(1).map(decodeURIComponent), query: url.searchParams, body: (body ?? {}) as Body, token });
        return { status: 200, body: reply };
      } catch (error) {
        if (error instanceof HttpError) return { status: error.status, body: { detail: error.message } };
        if (error instanceof Invalid) return { status: 422, body: { detail: [{ loc: ["body", error.message], msg: "Invalid value" }] } };
        throw error;
      }
    }
    return { status: 404, body: { detail: "Not found" } };
  }

  private on(method: string, path: string, run: Handler) {
    this.routes.push({ method, path: new RegExp(`^/api${path.replace(/:id/g, "(\\d+)").replace(/:key/g, "([^/]+)")}$`), run });
  }
  private get me(): Staff | null {
    const session = this.store.get("sessions", "me");
    return session && session.expires_at > this.store.stamp() ? this.store.get("staff", session.staff_id) ?? null : null;
  }
  private staff(method: string, path: string, run: (call: Call, me: Staff) => unknown) {
    this.on(method, path, (call) => {
      if (!this.me) throw new HttpError(401, "Sign in to continue");
      return run(call, this.me);
    });
  }
  private lead(method: string, path: string, run: (call: Call, me: Staff) => unknown) {
    this.staff(method, path, (call, me) => {
      if (me.role !== "lead") throw new HttpError(403, "Only a team lead can do this");
      return run(call, me);
    });
  }
  /** The customer's own conversation. A wrong id and a wrong token look the same. */
  private own(method: string, path: string, run: (conv: Conversation, call: Call) => unknown) {
    this.on(method, `/conversations/:key/${path}`, (call) => run(this.owned(call.params[0], call.token), { ...call, params: call.params.slice(1) }));
  }
  private owned(id: string, token: string | null): Conversation {
    const conv = this.store.customerConversation(id, token);
    if (!conv) throw missing("Conversation not found");
    return conv;
  }
  private conversation(id: string): Conversation {
    const conv = this.store.get("conversations", id);
    if (!conv) throw missing("Conversation not found");
    return conv;
  }
  private ticket(id: number | string): Ticket {
    const ticket = this.store.ticket(Number(id));
    if (!ticket) throw missing("Ticket not found");
    return ticket;
  }

  // What each side sees ---------------------------------------------------------------------

  /** Customers see the words, not the confidence, topic or staff surnames. */
  private forCustomer(m: Message | null, titles = new Map(this.engine.knowledge.retriever.chunks.map((c) => [c.id, c.title]))) {
    if (!m) return null;
    const { id, role, content, created_at, meta } = m;
    return { id, role, content, created_at, meta, author: firstName(m.author), sources: m.sources.flatMap((s) => titles.get(s) ?? []) };
  }
  private ticketView(ticket: Ticket, viewers = this.engine.router.present()) {
    return { ...ticket, approvals: this.engine.orders.waiting(ticket.conversation_id).length, promise: this.engine.promises.view(this.store.openPromise(ticket.id)), sla: state(ticket, this.store.now()), viewers: viewers.filter((v) => v.ticket_id === ticket.id) };
  }
  private orderView(conv: Conversation, o: Order, actor: "customer" | "agent" | "lead") {
    const { id, customer, status, eta, carrier, tracking, items, address, total, paid, payments, refunded, placed_at, delivered_at, rewards } = o;
    return {
      id, customer, status, eta, carrier, tracking, items, address, total, paid, payments, refunded, placed_at, delivered_at, rewards,
      address_line: addressLine(address), options: this.engine.orders.options(conv, o, actor),
    };
  }
  private actionView(a: ActionRow, internal = false) {
    const { id, order_id, kind, amount, state: status, params, created_at, note } = a;
    return {
      id, order_id, kind, title: data.actions.titles[kind], amount, state: status, params, created_at, note, needs_approval: a.decision.outcome === "approval",
      ...(kind === "change_address" && { address_line: addressLine(params.address!) }),
      ...(internal && {
        decision: a.decision, requested_by: a.requested_by, requested_by_id: a.requested_by_id, decided_by: a.decided_by, executed_at: a.executed_at,
        reversible: status === "executed" && a.before !== null,
      }),
    };
  }
  private person({ last_assigned_at: _, ...person }: Staff) {
    return person;
  }

  // Sessions and the widget ---------------------------------------------------------------------

  private customerRoutes() {
    const { store, engine } = this;
    const { orders } = engine;
    this.on("GET", "/health", () => ({
      status: "ok", company: data.company, provider: "mock", model: null, knowledge_base_chunks: engine.knowledge.retriever.chunks.length, nlu: "trained classifier", retrieval: "bm25",
    }));
    this.on("GET", "/auth/me", () => ({
      staff: this.me && this.person(this.me), demo: true, demo_staff: store.all("staff").map(({ id, name, role }) => ({ id, name, role })),
    }));
    this.on("POST", "/auth/demo", ({ body }) => {
      const person = store.get("staff", whole(body, "staff_id"));
      if (!person) throw missing("Not found");
      store.put("sessions", "me", { staff_id: person.id, expires_at: iso(store.now() + data.sessionHours * HOUR) });
      return this.person(person);
    });
    this.on("POST", "/auth/sign-in", () => {
      throw new HttpError(401, "Email or password is wrong"); // The sample staff have no passwords.
    });
    this.on("POST", "/auth/sign-out", () => {
      store.remove("sessions", "me");
      return { ok: true };
    });

    this.on("POST", "/chat", ({ body, token }) => {
      const message = text(body, "message", 2000);
      const id = maybe(body, "conversation_id", () => loose(body, "conversation_id", 64));
      const name = loose(body, "customer_name", 80, "Guest");
      const email = maybe(body, "customer_email", () => loose(body, "customer_email", 120));
      const client = clientId(body);
      this.limiter.allow("chat", 60, 60);
      if (id) {
        this.owned(id, token);
        this.limiter.allow(`chat:${id}`, 20, 60);
      } else this.limiter.allow("new-chat", 20, 600);
      const r = engine.handle(message, id, name, email, client);
      return {
        conversation_id: r.conversation_id, token: r.token, escalated: r.escalated, ticket_id: r.ticket?.id ?? null,
        user_message: this.forCustomer(r.user_message), reply: this.forCustomer(r.reply),
      };
    });
    this.own("GET", "messages", (conv, { query }) => {
      const ticket = store.openTicketFor(conv.id);
      const promise = engine.promises.view(ticket && store.openPromise(ticket.id));
      return {
        status: conv.status, ticket_id: ticket?.id ?? null, agent: firstName(ticket?.assignee ?? null), verified: orders.verifiedEmail(conv) !== null,
        promise: promise && !promise.late ? promise.label : null,
        messages: store.messages(conv.id, Number(query.get("after") ?? 0)).map((m) => this.forCustomer(m)),
      };
    });
    this.own("POST", "escalate", (conv) => ({ ticket_id: engine.escalateManually(conv.id).id }));
    this.own("POST", "feedback", (conv, { body }) => {
      const helpful = yes(body, "helpful");
      store.updateConversation(conv.id, { csat: helpful ? 5 : 1, ...(helpful && conv.status === "bot_active" && { status: "resolved" }) });
      return { ok: true };
    });

    this.own("POST", "verify", (conv, { body }) => {
      const order = matching(body, "order_id", ORDER_NUMBER);
      const email = matching(body, "email", EMAIL, 120);
      this.limiter.allow(`verify:${conv.id}`, 5, 900);
      this.limiter.allow("verify", 20, 3600);
      return orders.startVerification(conv.id, `FW-${strip(order).slice(-5)}`, email);
    });
    this.own("POST", "verify/confirm", (conv, { body }) => {
      const id = loose({ id: body.verification_id ?? 0 }, "id", 64);
      const code = matching(body, "code", regex("^\\d{6}$"));
      this.limiter.allow("code", 30, 900);
      orders.confirmVerification(conv.id, id, code);
      return { verified: true };
    });
    this.own("GET", "orders", (conv) => {
      const email = orders.verifiedEmail(conv);
      if (email === null) throw new HttpError(403, "Verify an order first");
      return orders.forEmail(email).map((o) => this.orderView(conv, o, "customer"));
    });
    this.own("POST", "actions", (conv, { body }) => {
      const wanted = orderAction(body);
      this.limiter.allow(`action:${conv.id}`, 20, 600);
      return this.actionView(orders.quote(conv, wanted.order_id, wanted.kind, wanted.params()));
    });
    this.own("POST", "actions/:key/confirm", (conv, { params }) => this.actionView(engine.confirmAction(conv.id, params[0])));
  }

  // The inbox -----------------------------------------------------------------------------------------

  /** Changes status or priority. Call inside a transaction. */
  private setTicket(id: number, wanted: Partial<Pick<TicketRow, "status" | "priority">>, me: Staff, version: number | null = null) {
    const { store } = this;
    const ticket = this.ticket(id);
    const changed = Object.entries(wanted).filter(([k, v]) => ticket[k as "status"] !== v);
    if (!changed.length) return;
    const fields: Partial<TicketRow> = Object.fromEntries(changed);
    const conv = ticket.conversation_id;
    if (fields.status === "resolved") {
      const [waiting] = this.engine.orders.waiting(conv);
      if (waiting) throw conflict(`${describe(waiting)} is still waiting for a decision`);
      fields.resolved_at = store.stamp();
      this.engine.promises.resolved(id, fields.resolved_at);
      store.updateConversation(conv, { status: "closed" });
      store.addMessage(conv, "system", "The support team marked this conversation as resolved.");
    } else if (fields.status && ticket.status === "resolved") {
      const other = store.openTicketFor(conv);
      if (other) throw conflict(`This customer already has open ticket #${other.id}`);
      fields.resolved_at = null;
      this.engine.promises.reopened(id);
      store.updateConversation(conv, { status: "escalated" });
      store.addMessage(conv, "system", "The support team reopened this conversation.");
    }
    store.updateTicket(id, fields, version);
    store.log(me.name, "ticket.updated", `#${id}`, changed.map(([k, v]) => `${k}: ${v}`).join(", "));
  }
  private give(id: number, staffId: number | null, me: Staff, version: number | null = null) {
    this.ticket(id);
    const person = staffId === null ? null : this.store.get("staff", staffId);
    if (person === undefined) throw missing("No such person");
    this.engine.router.give(id, person, me.name, version);
    this.store.log(me.name, "ticket.assigned", `#${id}`, person?.name ?? "queue");
  }

  private staffRoutes() {
    const { store, engine } = this;
    const { orders, router, incidents, promises } = engine;
    this.staff("GET", "/conversations", ({ query }) => store.listConversations(query.get("status"), Number(query.get("limit") ?? 50), query.get("q")));
    this.staff("GET", "/conversations/:key", ({ params: [id] }) => {
      const { token_hash: _, ...conv } = this.conversation(id);
      return { ...conv, messages: store.messages(id, 0, true), tickets: store.listTickets(null, id).map((t) => this.ticketView(t)) };
    });
    this.staff("POST", "/conversations/:key/take-over", ({ params: [id] }, me) => {
      this.conversation(id);
      return store.tx(() => {
        const ticket = engine.escalateManually(id, "Taken over by the team");
        if (ticket.assignee_id !== me.id) router.give(ticket.id, me, me.name);
        store.log(me.name, "ticket.taken", `#${ticket.id}`);
        return this.ticketView(this.ticket(ticket.id));
      });
    });
    this.staff("GET", "/tickets", ({ query }) => {
      // Open work first, the reply due soonest at the top.
      const viewers = router.present();
      incidents.scan();
      const known = incidents.byChat();
      const closed = (t: Ticket) => Number(t.status === "resolved");
      return store.listTickets(query.get("status")).map((t) => ({ ...this.ticketView(t, viewers), incident: known.get(t.conversation_id) ?? null }))
        .sort((a, b) => closed(a) - closed(b) || Number(a.sla.phase === "resolve") - Number(b.sla.phase === "resolve")
          || (closed(a) ? 0 : asc(a.sla.due_at, b.sla.due_at)) || desc(a.resolved_at ?? "", b.resolved_at ?? ""));
    });
    this.staff("PATCH", "/tickets/:id", ({ params, body }, me) => {
      const id = Number(params[0]);
      const status = maybe(body, "status", () => oneOf(body, "status", ["open", "in_progress", "resolved"] as const));
      const priority = maybe(body, "priority", () => oneOf(body, "priority", PRIORITIES));
      const version = maybe(body, "version", () => whole(body, "version"));
      return store.tx(() => {
        this.setTicket(id, { ...(status && { status }), ...(priority && { priority }) }, me, version);
        router.drain();
        return this.ticketView(this.ticket(id));
      });
    });
    this.staff("POST", "/tickets/bulk", ({ body }, me) => {
      const ids = list(body, "ids", 100, whole);
      if (!ids.length) throw new Invalid("ids");
      const status = maybe(body, "status", () => oneOf(body, "status", ["resolved"] as const));
      const priority = maybe(body, "priority", () => oneOf(body, "priority", PRIORITIES));
      const person = maybe(body, "staff_id", () => whole(body, "staff_id"));
      // All of the selected tickets change, or none of them.
      store.tx(() => {
        for (const id of new Set(ids)) {
          if (person !== null) this.give(id, person, me);
          this.setTicket(id, { ...(status && { status }), ...(priority && { priority }) }, me);
        }
        router.drain();
      });
      return { changed: new Set(ids).size };
    });
    this.staff("POST", "/tickets/:id/assign", ({ params, body }, me) => {
      if (body.staff_id === undefined) throw new Invalid("staff_id");
      const person = maybe(body, "staff_id", () => whole(body, "staff_id"));
      const version = maybe(body, "version", () => whole(body, "version"));
      return store.tx(() => {
        this.give(Number(params[0]), person, me, version);
        return this.ticketView(this.ticket(params[0]));
      });
    });
    this.staff("POST", "/tickets/:id/reply", ({ params, body }, me) => {
      const content = text(body, "content", 4000);
      const last = maybe(body, "last_message_id", () => whole(body, "last_message_id"));
      const client = clientId(body);
      const track = yes(body, "track", true);
      const keeps = maybe(body, "keeps", () => yes(body, "keeps"));
      return store.tx(() => {
        const ticket = this.ticket(params[0]);
        const conv = ticket.conversation_id;
        const sent = client && store.messageByClientId(conv, client);
        if (sent) return sent;
        if (ticket.status === "resolved") throw conflict("This ticket is resolved. Reopen it to reply.");
        const newer = last === null ? undefined : store.messages(conv, last).filter((m) => m.role === "agent" || m.role === "user").at(-1);
        if (newer) throw conflict(`${newer.author || "The customer"} wrote while you were typing. Check the new message first.`);
        const message = store.addMessage(conv, "agent", content, { author: me.name, client_id: client });
        store.updateTicket(ticket.id, {
          ...(!ticket.first_agent_reply_at && { first_agent_reply_at: message.created_at }),
          ...(ticket.status === "open" && { status: "in_progress" }),
          ...(!ticket.assignee_id && { assignee: me.name, assignee_id: me.id }),
        });
        promises.replied(ticket.id, message, keeps, track);
        return message;
      });
    });
    this.staff("POST", "/tickets/:id/promise", ({ params, body }) => {
      const content = loose({ content: body.content ?? 0 }, "content", 4000);
      return promises.preview(this.ticket(params[0]).id, content);
    });
    this.staff("POST", "/promises/:id/done", ({ params }, me) => {
      promises.done(Number(params[0]), me.name);
      return { ok: true };
    });
    this.staff("POST", "/promises/:id/reopen", ({ params }, me) => {
      promises.reopen(Number(params[0]), me.name);
      return { ok: true };
    });
    this.staff("POST", "/tickets/:id/notes", ({ params, body }, me) => {
      const content = text(body, "content", 4000);
      return store.addMessage(this.ticket(params[0]).conversation_id, "note", content, { author: me.name });
    });
    this.staff("POST", "/tickets/:id/draft", ({ params }, me) => {
      this.limiter.allow(`draft:${me.id}`, 30, 300);
      return engine.draftReply(this.ticket(params[0]).conversation_id);
    });
    this.staff("POST", "/tickets/:id/presence", ({ params, body }, me) => router.seen(this.ticket(params[0]).id, me.id, yes(body, "typing", false)));
    this.staff("DELETE", "/tickets/:id/presence", ({ params }, me) => {
      router.left(Number(params[0]), me.id);
      return { ok: true };
    });
    this.staff("GET", "/tickets/:id/context", ({ params }, me) => {
      const conv = this.conversation(this.ticket(params[0]).conversation_id);
      const email = orders.verifiedEmail(conv);
      const found = new Map((email ? orders.forEmail(email) : []).map((o) => [o.id, o]));
      for (const m of store.messages(conv.id)) {
        if (m.role !== "user") continue;
        for (const id of orderIds(m.content)) {
          const order = orders.get(id);
          if (order && !found.has(id)) found.set(id, order);
        }
      }
      const earlier = conv.verified_email ? store.all("conversations").reverse().filter((c) => c.customer_email === conv.verified_email && c.id !== conv.id)
        .sort((a, b) => desc(a.created_at, b.created_at)).slice(0, 5).map(({ id, intent, status, created_at }) => ({ id, intent, status, created_at })) : [];
      return {
        verified: email !== null,
        orders: [...found.values()].map((o) => ({ ...this.orderView(conv, o, me.role), mine: o.email === conv.verified_email })),
        actions: orders.forConversation(conv.id).map((a) => this.actionView(a, true)),
        earlier,
      };
    });
    this.staff("POST", "/tickets/:id/request-verification", ({ params }, me) =>
      store.addMessage(this.ticket(params[0]).conversation_id, "system", `${firstName(me.name)} asked you to confirm it's you.`, { meta: { offer: { kind: "verify", reason: null } } }));
    this.staff("POST", "/tickets/:id/actions", ({ params, query, body }, me) => {
      const wanted = orderAction(body);
      const conv = this.conversation(this.ticket(params[0]).conversation_id);
      if (query.get("dry_run") === "true") {
        const order = orders.get(wanted.order_id);
        if (!order) throw missing("Order not found");
        return orders.evaluate(conv, order, wanted.kind, wanted.params(), me.role);
      }
      return store.tx(() => {
        const sent = wanted.client && orders.sent(conv.id, me.id, wanted.client);
        if (sent) return this.actionView(sent, true);
        const quoted = orders.quote(conv, wanted.order_id, wanted.kind, wanted.params(), me, wanted.client);
        return this.actionView(engine.confirmAction(conv.id, quoted.id, me), true);
      });
    });
    this.staff("POST", "/actions/:key/decision", ({ params: [id], body }, me) =>
      this.actionView(orders.decide(id, me, yes(body, "approve"), strip(loose(body, "note", 500))), true));
    this.staff("POST", "/actions/:key/reverse", ({ params: [id] }, me) => this.actionView(orders.reverse(id, me), true));
  }

  // Team, settings and reports ----------------------------------------------------------------------------

  private teamRoutes() {
    const { store, engine } = this;
    const { orders, router } = engine;
    this.staff("GET", "/team", () => {
      const load = router.loads();
      return store.all("staff").map((p) => ({ ...this.person(p), load: load.get(p.id) ?? 0 }));
    });
    this.staff("POST", "/me/availability", ({ body }, me) => {
      const status = oneOf(body, "status", ["available", "away"] as const);
      const returned = router.setStatus(me, status);
      store.log(me.name, "staff.status", me.name, status);
      return { status, returned };
    });
    this.lead("PATCH", "/team/:id", ({ params, body }, me) => {
      const skills = maybe(body, "skills", () => list(body, "skills", 20, (b, k) => loose(b, k, Infinity)));
      const capacity = maybe(body, "capacity", () => whole(body, "capacity", 1, 30));
      const person = store.get("staff", Number(params[0]));
      if (!person) throw missing("No such person");
      if (skills?.some((s) => !(s in data.intents))) throw refused("Unknown skill");
      store.tx(() => {
        store.patch("staff", person.id, { ...(skills && { skills }), ...(capacity !== null && { capacity }) });
        store.log(me.name, "staff.updated", person.name, capacity ? `capacity ${capacity}` : "skills");
        router.drain();
      });
      return this.person(store.get("staff", person.id)!);
    });
    this.staff("GET", "/settings/limits", () => orders.limits());
    this.lead("PUT", "/settings/limits", ({ body }, me) => {
      const next: Limits = {
        auto_refund: whole(body, "auto_refund", 0, 100_000), auto_refund_30d: whole(body, "auto_refund_30d", 0, 500_000), agent_refund: whole(body, "agent_refund", 0, 500_000),
        change_window_minutes: whole(body, "change_window_minutes", 0, 1440), claim_days: whole(body, "claim_days", 0, 365), claim_days_rewards: whole(body, "claim_days_rewards", 0, 365),
      };
      return store.tx(() => {
        const before = orders.limits();
        orders.setLimits(next);
        const changes = (Object.keys(next) as (keyof Limits)[]).filter((k) => before[k] !== next[k]).map((k) => `${k}: ${before[k]} to ${next[k]}`);
        if (changes.length) store.log(me.name, "limits.updated", "Refund limits", changes.join(", "));
        return next;
      });
    });
    this.lead("GET", "/audit", ({ query }) => store.all("audit").filter((a) => a.id < Number(query.get("before") || Infinity)).reverse().slice(0, 50));
    this.staff("GET", "/report", ({ query }) => report(store, Number(query.get("days") ?? 14)));
    this.staff("GET", "/model-quality", () => data.quality);
  }

  // Help center and incidents ------------------------------------------------------------------------------------

  private article(b: Body) {
    const id = maybe(b, "id", () => loose(b, "id", 80));
    const source = text(b, "source", 80), title = text(b, "title", 120, 3), content = text(b, "text", 3000, 20);
    const questions = list(b, "questions", 10, (q, k) => loose({ q: q[k] ?? 0 }, "q", 500));
    const version = maybe(b, "version", () => whole(b, "version"));
    const reason = loose(b, "reason", 300);
    return { change: { id, source, title, text: content }, questions, version, reason };
  }
  private inSection(source: string) {
    if (!this.engine.knowledge.sections().has(source)) throw refused("Unknown section");
  }

  private knowledgeRoutes() {
    const { engine } = this;
    const { knowledge, incidents, orders } = engine;
    this.staff("GET", "/knowledge-base", ({ query }) => {
      const asked = query.get("q");
      if (!asked) return knowledge.articles();
      const articles = new Map(knowledge.articles().map((a) => [a.id, a]));
      return knowledge.retriever.search(asked, 8).map((h) => ({ ...articles.get(h.chunk.id)!, score: round(h.score, 2) }));
    });
    this.staff("GET", "/knowledge-base/sections", () => [...knowledge.sections().keys()]);
    this.staff("POST", "/articles/check", ({ body }, me) => {
      const a = this.article(body);
      this.limiter.allow(`check:${me.id}`, 60, 300);
      this.inSection(a.change.source);
      return knowledge.check(a.change, a.questions);
    });
    this.staff("POST", "/articles", ({ body }, me) => {
      const a = this.article(body);
      this.inSection(a.change.source);
      return knowledge.publish(a.change, me, a.questions, a.version, a.reason);
    });
    this.staff("GET", "/articles/:key/history", ({ params: [id] }) => knowledge.history(id));
    this.staff("POST", "/articles/:key/restore", ({ params: [id], body }, me) => knowledge.restore(id, whole(body, "version"), me, loose(body, "reason", 300)));
    this.lead("POST", "/articles/:key/remove", ({ params: [id], body }, me) => knowledge.remove(id, me, loose(body, "reason", 300)));
    this.staff("GET", "/gaps", () => knowledge.gaps());
    this.staff("GET", "/gaps/:key", ({ params: [key] }) => knowledge.draft(key));
    this.staff("POST", "/gaps/dismiss", ({ body }, me) => {
      const question = text(body, "question", 500);
      if (yes(body, "dismissed", true)) knowledge.dismiss(question, me.name);
      else knowledge.undismiss(question);
      return { ok: true };
    });

    this.staff("GET", "/incidents", () => {
      incidents.scan();
      return incidents.all();
    });
    const wording = (b: Body) => [text(b, "title", 80, 3), text(b, "reply", 1000, 3)] as const;
    this.lead("POST", "/incidents", ({ body }, me) => incidents.report(...wording(body), me.name));
    this.lead("POST", "/incidents/:id/open", ({ params, body }, me) => incidents.open(Number(params[0]), ...wording(body), me.name));
    this.lead("PATCH", "/incidents/:id", ({ params, body }, me) => incidents.edit(Number(params[0]), text(body, "reply", 1000, 3), me.name));
    this.lead("POST", "/incidents/:id/dismiss", ({ params }, me) => {
      incidents.dismiss(Number(params[0]), me.name);
      return { ok: true };
    });
    this.lead("POST", "/incidents/:id/resolve", ({ params, body }, me) => {
      const message = text(body, "message", 1000, 3);
      const closing = yes(body, "close_tickets", false);
      return this.store.tx(() => {
        const { view, open } = incidents.resolve(Number(params[0]), message, me.name);
        if (!closing) return view;
        for (const id of open) // A refund on it may still need a decision.
          if (!orders.waiting(this.ticket(id).conversation_id).length) this.setTicket(id, { status: "resolved" }, me);
        engine.router.drain();
        return incidents.view(incidents.get(view.id));
      });
    });
  }
}

const addressLine = (a: Address) => `${a.line1}, ${a.city}, ${a.region} ${a.postcode}`;
