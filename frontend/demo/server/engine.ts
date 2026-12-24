/** One customer message: read it, look up orders, find the article, quote it, or hand over (engine.py, providers/mock.py). */
import { longDate, MINUTE, parse } from "./clock";
import { data } from "./data";
import { Incidents } from "./incidents";
import { Knowledge } from "./knowledge";
import { read, tokenize, wantsHuman, type Hit, type Reading, type Retriever } from "./language";
import { Orders, type Order } from "./orders";
import { Promises } from "./promises";
import { cut, digest, fixed, regex, round, strip } from "./python";
import { refused, type Message, type Offer, type Staff, type Store, type Ticket } from "./store";
import { Router } from "./team";
import type { Priority } from "./data";

interface Result { answer: string; intent: string; confidence: number; reason?: string; sources: string[] }
interface Handover { reason: string; priority: Priority }
type Shown = Record<string, Pick<Order, "status" | "eta"> & { delivered_on?: string } & Partial<Pick<Order, "carrier" | "tracking">> & { items?: string[] }>;

const REOPEN = 10 * MINUTE; // How long a lost first message can be sent again.
const APPROVALS: Record<string, string> = { refund: "Refund", cancel_order: "Cancellation", change_address: "Address change" };
const ASKED = "Customer requested a human agent";
const UPSET = "Frustrated customer / complaint";
const OFFERS = data.offers.map(([kind, reason, p]) => ({ kind, reason, test: regex(p, "i") }));
const smallTalk = (intent: string) => intent in data.smallTalk;

/** The handover policy. Order matters: the first rule that fits names the reason. */
function handover(nlu: Reading, r: Result, previousLow: boolean): Handover | null {
  const because = (reason: string, priority: Priority = "normal") => ({ reason, priority });
  if (wantsHuman(nlu) || r.intent === "human_handoff") return because(ASKED);
  if (nlu.sentiment <= -0.6 || nlu.intent === "complaint" || r.intent === "complaint") return because(UPSET, "high");
  if (r.reason) return because(r.reason);
  if (nlu.needs_action) return because("Needs manual action (damage, billing error or claim)");
  if (smallTalk(r.intent)) return null;
  if (r.confidence < data.threshold) return because(`Low confidence (${fixed(r.confidence, 2)})`);
  if (previousLow && r.confidence < data.threshold + 0.15) return because("Repeated uncertain answers");
  return null;
}

/** The self-service button under an answer. It only opens the form: the policy decides what happens. */
function offer(text: string, nlu: Reading, hasOrder: boolean, verified: boolean): Offer | null {
  for (const { kind, reason, test } of OFFERS)
    if (test.test(text) && (kind === "refund" ? nlu.needs_action : nlu.intent === "order_change")) return { kind, reason };
  return nlu.intent === "order_status" && hasOrder && !verified ? { kind: "track", reason: null } : null;
}

function line(id: string, o: Shown[string]): string {
  const items = o.items?.length ? ` (${o.items.join(", ")})` : "";
  if (o.status === "Cancelled") return `Order ${id}${items} was cancelled.`;
  const when = !o.eta ? "" : o.eta.startsWith("ships") ? ` and ${o.eta}` : `, estimated delivery: ${o.eta}`;
  return `Order ${id}${items} ${o.delivered_on ? `was **delivered on ${o.delivered_on}**` : `is currently **${o.status}**`}${when}.`
    + (o.tracking ? ` ${o.carrier} tracking number: ${o.tracking}.` : "");
}

/** Answers with sentences from the best article, never with words of its own. */
function answer(text: string, nlu: Reading, context: Hit[], orders: Shown): Result {
  const say = (answer: string, confidence: number, intent = nlu.intent, sources: string[] = []) => ({ answer, confidence, intent, sources });
  if (smallTalk(nlu.intent)) return say(data.smallTalk[nlu.intent].replace("{company}", data.company), 0.95);
  const found = Object.entries(orders);
  if (found.length && ["order_status", "shipping", "product_info", "greeting", "other"].includes(nlu.intent))
    return say(`${found.map(([id, o]) => line(id, o)).join(" ")} Anything else I can help with?`, 0.92, "order_status", ["orders"]);
  if (nlu.intent === "order_status" && nlu.order_ids.length)
    return say(`I couldn't find an order with the number ${nlu.order_ids[0]}. Could you double-check it? It's in your confirmation email and looks like FW-10234.`, 0.7);
  if (nlu.intent === "order_status" && !nlu.needs_action)
    return say("I can check that for you. What's your order number? It's in your confirmation email and looks like FW-10234.", 0.8);
  const best = context[0]?.chunk;
  if (!best || nlu.intent === "other") return { ...say("I'm not sure I have the right answer for that.", 0.15), reason: "No matching knowledge base article" };

  const terms = new Set(tokenize(text));
  const shared = (other: string) => new Set(tokenize(other).filter((t) => terms.has(t))).size;
  const picked = best.text.split(/(?<=[.!?])\s+/).map(strip).filter(Boolean)
    .map((sentence, at) => ({ sentence, at, score: shared(sentence) }))
    .sort((a, b) => b.score - a.score).slice(0, 2).sort((a, b) => a.at - b.at);
  const relevance = shared(`${best.title} ${best.text}`) / Math.max(terms.size, 1);
  const w = data.intentWeight;
  return say(picked.map((p) => p.sentence).join(" "), round(w * nlu.confidence + (1 - w) * relevance, 3), nlu.intent, [best.id]);
}

function handoverMessage(r: Result, h: Handover, ticket: number): string {
  const ref = `(ticket #${ticket})`;
  const hours = "Our team is online Mon-Fri 8 AM-6 PM and Sat 9 AM-1 PM MT.";
  if (h.reason === ASKED) return `Of course. I've connected you with our support team ${ref}. A specialist will reply right here in this chat. ${hours}`;
  if (h.reason === UPSET) return `I'm really sorry about this experience. I've flagged your conversation as a priority for our support team ${ref}, and a specialist will take it from here. ${hours}`;
  if (h.reason.startsWith("Needs manual action") && r.answer) return `${r.answer}\n\nI've also opened ticket #${ticket} so a specialist can sort this out for you personally. They'll reply right here.`;
  if (r.answer && r.confidence >= 0.2) return `${r.answer}\n\nI'm not fully sure this answers your question, so I've also passed it to our support team ${ref}. ${hours}`;
  return `I don't want to give you a wrong answer, so I've passed your question to our support team ${ref}. A specialist will reply here shortly. ${hours}`;
}

export class Engine {
  readonly orders: Orders;
  readonly router: Router;
  readonly promises: Promises;
  readonly incidents: Incidents;
  readonly knowledge: Knowledge;
  private intents = new Map<string, string>();

  constructor(readonly store: Store) {
    this.orders = new Orders(store);
    this.router = new Router(store);
    this.promises = new Promises(store);
    this.incidents = new Incidents(store);
    this.knowledge = new Knowledge(store, (retriever, question) => this.find(retriever, question));
  }

  /** The section the bot would answer from, found the way a live chat finds it. */
  private find(retriever: Retriever, question: string): Hit | undefined {
    if (!this.intents.has(question)) this.intents.set(question, read(question).intent);
    return retriever.search(question, 1, data.intentSources[this.intents.get(question)!])[0];
  }

  handle(text: string, convId: string | null, name: string, email: string | null, clientId: string | null) {
    const { store } = this;
    let id = convId, token: string | null = null;
    if (!id) {
      token = store.machine.secret(24);
      // A browser that never got the answer sends its first message again without a chat id.
      id = (clientId && clientId.length >= 32 && store.openedWith(clientId, store.now() - REOPEN)) || null;
      if (id) store.updateConversation(id, { token_hash: digest(token) });
      else id = store.createConversation(name, email, undefined, token).id;
    }
    return { ...this.turn(id, text, clientId), conversation_id: id, token };
  }

  private turn(id: string, text: string, clientId: string | null) {
    const { store } = this;
    const reply = (user_message: Message, bot: Message | null = null, escalated = false, ticket?: Ticket, nlu?: Reading) => ({ user_message, reply: bot, escalated, ticket, nlu });
    const seen = clientId && store.messageByClientId(id, clientId);
    if (seen) { // The customer's browser retried a message that already arrived.
      const next = store.messages(id, seen.id).find((m) => m.role === "assistant" || m.role === "user");
      const ticket = store.openTicketFor(id);
      return reply(seen, next?.role === "assistant" ? next : null, !!ticket, ticket);
    }
    return store.tx(() => {
      const conv = store.get("conversations", id)!;
      const history = store.messages(id);
      const asked = store.addMessage(id, "user", text, { client_id: clientId });
      if (conv.status === "closed" || conv.status === "resolved") store.updateConversation(id, { status: "bot_active" });
      // Once a person owns the conversation the bot stays quiet.
      if (conv.status === "escalated") return reply(asked, null, true);

      const started = store.machine.ms();
      const nlu = read(text);
      if (!wantsHuman(nlu) && !smallTalk(nlu.intent)) {
        const known = this.incidents.holdingReply(id, text);
        if (known) {
          const bot = store.addMessage(id, "assistant", known, { intent: nlu.intent });
          store.updateConversation(id, { intent: conv.intent || nlu.intent });
          return reply(asked, bot);
        }
      }
      const email = this.orders.verifiedEmail(conv);
      const { result, orders } = this.respond(text, history, nlu, email);
      const last = history.filter((m) => m.role === "assistant").at(-1);
      const previousLow = !!last && last.confidence !== null && last.confidence < data.threshold + 0.15 && !smallTalk(last.intent ?? "");
      const decision = handover(nlu, result, previousLow);
      const button = offer(text, nlu, Object.keys(orders).length > 0, email !== null);
      let ticket: Ticket | undefined;
      let words = result.answer;
      if (decision) {
        if (data.sensitive.includes(result.intent) && decision.priority === "normal") decision.priority = "high";
        ticket = this.escalate(id, history, text, result.intent, decision);
        words = handoverMessage(result, decision, ticket.id);
      }
      const bot = store.addMessage(id, "assistant", words, {
        intent: result.intent, confidence: result.confidence, response_ms: Math.trunc(store.machine.ms() - started), sources: result.sources,
        meta: button && { offer: button },
      });
      store.updateConversation(id, {
        intent: !conv.intent || ["greeting", "thanks", "other"].includes(conv.intent) ? result.intent : conv.intent,
        ...(decision ? { status: "escalated" } : result.intent === "thanks" && history.length > 1 ? { status: "resolved" } : {}),
      });
      return reply(asked, bot, !!decision, ticket, nlu);
    });
  }

  private respond(text: string, history: Message[], nlu: Reading, email: string | null) {
    const orders = this.ordersFor(nlu, email);
    // Short follow-ups ("and for Canada?") inherit the previous question's topic.
    const query = tokenize(text).length < 3 ? `${history.filter((m) => m.role === "user").at(-1)?.content ?? ""} ${text}` : text;
    const hits = this.knowledge.retriever.search(query, data.topK, data.intentSources[nlu.intent]);
    const context = hits.filter((h) => h.score >= hits[0].score * 0.35);
    return { orders, context, result: answer(text, nlu, context, orders) };
  }
  /** Order numbers are easy to guess, so without a verified customer the answer has the status and nothing else. */
  private ordersFor(nlu: Reading, email: string | null): Shown {
    let found = nlu.order_ids.map((id) => this.orders.get(id)).filter((o) => o !== undefined);
    if (!found.length && email && nlu.intent === "order_status") found = this.orders.forEmail(email).filter((o) => o.status !== "Cancelled").slice(0, 2);
    return Object.fromEntries(found.map((o) => [o.id, {
      status: o.status, ...(o.delivered_at ? { eta: null, delivered_on: longDate(parse(o.delivered_at)) } : { eta: o.eta }),
      ...(o.email === email && { carrier: o.carrier, tracking: o.tracking, items: o.items.map((i) => i.name) }),
    }]));
  }

  private escalate(id: string, history: Message[], text: string, intent: string, h: Handover): Ticket {
    const first = history.find((m) => m.role === "user")?.content ?? text;
    let summary = `Topic: ${data.intents[intent] ?? intent}. First message: "${cut(first, 160)}"`;
    if (text && text !== first) summary += ` Latest: "${cut(text, 160)}"`;
    const ticket = this.store.createTicket(id, { reason: h.reason, summary, priority: h.priority, category: intent });
    this.router.assign(ticket.id);
    return this.store.ticket(ticket.id)!;
  }
  escalateManually = (id: string, reason = ASKED, priority: Priority = "normal"): Ticket => this.store.tx(() => {
    const existing = this.store.openTicketFor(id);
    if (existing) return existing;
    const intent = this.store.get("conversations", id)!.intent || "human_handoff";
    const ticket = this.escalate(id, this.store.messages(id), "", intent, { reason, priority });
    this.store.addMessage(id, "system", `Conversation handed over to the support team (ticket #${ticket.id}).`);
    this.store.updateConversation(id, { status: "escalated" });
    return ticket;
  });

  /** One that needs a person gets a ticket if there is none yet. */
  confirmAction = (convId: string, actionId: string, staff: Staff | null = null) => this.store.tx(() => {
    const action = this.orders.confirm(this.store.get("conversations", convId)!, actionId, staff);
    if (action.state === "pending") {
      const ticket = this.escalateManually(convId, `${APPROVALS[action.kind]} needs approval`, "high");
      if (ticket.priority === "low" || ticket.priority === "normal") this.store.updateTicket(ticket.id, { priority: "high" });
    }
    return action;
  });

  /** A suggested answer to the customer's last messages. Nothing is sent. */
  draftReply(id: string) {
    const history = this.store.messages(id);
    const last = history.findLastIndex((m) => m.role === "user");
    if (last < 0) throw refused("The customer has not written anything yet");
    const since = history.slice(0, last).findLastIndex((m) => m.role === "agent");
    const text = history.slice(since + 1, last + 1).filter((m) => m.role === "user").slice(-3).map((m) => m.content).join(" ");
    const { result, context } = this.respond(text, history.slice(0, last), read(text), this.orders.verifiedEmail(this.store.get("conversations", id)!));
    const titles = new Map(context.map((h) => [h.chunk.id, h.chunk.title]));
    return { content: result.answer, confidence: result.confidence, sources: result.sources.flatMap((s) => titles.get(s) ?? []) };
  }
}
