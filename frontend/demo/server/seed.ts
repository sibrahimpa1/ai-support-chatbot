/** The sample month and the open queue (seed.py), drawn with the same random numbers as on the server. */
import { addMinutes, DAY, HOUR, iso, MINUTE, REPLY, SECOND } from "./clock";
import { data, type Live, type Topic } from "./data";
import type { Engine } from "./engine";
import { chars, Random, round } from "./python";
import type { Staff, Store } from "./store";

const { names, staff, history, spike, queue } = data.seed;
const CONVERSATIONS = 380, DAYS = 30, SEED = 7;
const email = (name: string) => `${name.split(" ")[0].toLowerCase()}@example.com`;

export function seed(engine: Engine, sample: boolean) {
  staff.forEach(([name, role, skills, capacity], i) => engine.store.put("staff", i + 1, {
    id: i + 1, name, email: `${name.split(" ")[0].toLowerCase()}@fernway.example`, role, skills, capacity, status: "available", last_assigned_at: null,
  }));
  if (!sample) return;
  past(engine, new Random(SEED));
  open(engine);
  outage(engine);
}

function past({ store, promises }: Engine, rng: Random) {
  const now = store.now();
  const starts: number[] = [];
  for (let i = 0; i < CONVERSATIONS; i++) {
    // Volume grows toward today, with quieter weekends.
    let offset = Math.min(Math.trunc(rng.triangular(0, DAYS, 0)), DAYS - 1);
    const weekday = (new Date((now - offset * DAY) / 1000).getUTCDay() + 6) % 7;
    if (weekday >= 5 && rng.random() < 0.4) offset = Math.min(offset + 2, DAYS - 1);
    starts.push(now - Math.round(offset * DAY + rng.uniform(4, 20) * HOUR));
  }
  const weights = history.map((t) => t.weight);
  for (const start of starts.sort((a, b) => a - b)) {
    const topic: Topic = rng.weighted(history, weights);
    const name = rng.choice(names);
    const conv = store.createConversation(name, email(name), start).id;
    store.addMessage(conv, "user", rng.choice(topic.questions), {}, start);
    const ms = Math.max(Math.trunc(rng.gauss(1400, 350)), 350);
    const botAt = start + ms * 1000;
    const gap = topic.unhappy > 0.5;
    // A weak answer is sometimes accepted by the bot and only the rating shows it.
    const handed = topic.reason !== null && !(gap && rng.random() < 0.35);
    const confidence = topic.reason === null ? rng.uniform(0.72, 0.97) : rng.uniform(0.18, 0.42);
    store.addMessage(conv, "assistant", topic.reply, { intent: topic.intent, confidence: round(confidence, 2), response_ms: ms }, botAt);
    const rated = rng.random() < 0.55;
    const csat = rated ? (rng.random() < topic.unhappy ? 1 : 5) : null;
    if (!handed) {
      store.updateConversation(conv, { intent: topic.intent, csat, status: rng.random() < 0.85 ? "resolved" : "bot_active" }, botAt);
      continue;
    }
    const ticket = store.createTicket(conv, { reason: topic.reason!, priority: topic.priority, category: topic.intent, summary: "" }, botAt);
    const everyone = store.all("staff");
    const skilled = everyone.filter((s) => s.skills.includes(topic.intent));
    const agent: Staff = rng.choice(skilled.length ? skilled : everyone);
    let replied = addMinutes(botAt, REPLY[topic.priority] * rng.triangular(0.05, 1.25, 0.35));
    const resolved = Math.min(addMinutes(replied, rng.uniform(5, 90)), now - 5 * MINUTE);
    replied = Math.min(replied, resolved);
    const answer = rng.choice(topic.agent);
    if (topic.promise && resolved - replied > 5 * MINUTE) {
      promises.replied(ticket.id, store.addMessage(conv, "agent", topic.promise, { author: agent.name }, replied));
      promises.replied(ticket.id, store.addMessage(conv, "agent", answer, { author: agent.name }, resolved), true, false);
    } else store.addMessage(conv, "agent", answer, { author: agent.name }, replied);
    store.updateTicket(ticket.id, { status: "resolved", assignee: agent.name, assignee_id: agent.id, first_agent_reply_at: iso(replied), resolved_at: iso(resolved) });
    store.updateConversation(conv, { intent: topic.intent, status: "closed", csat: rated ? (rng.random() < 0.85 ? 5 : 1) : null }, resolved);
  }
}

/** Spreads the messages between start and end. Returns when an agent first wrote. */
function turns(store: Store, conv: string, lines: Live["turns"], start: number, end: number, intent: string, author: string | null = null): number | null {
  let first: number | null = null;
  lines.forEach(([role, text], i) => {
    const at = i < 2 ? start + 2 * i * SECOND : start + Math.round((end - start) * (i / lines.length));
    const bot = role === "assistant" && { intent, confidence: round(0.34 + (chars(text) % 50) / 100, 2), response_ms: 900 };
    store.addMessage(conv, role, text, { ...bot, ...(role === "agent" && { author }) }, at);
    if (role === "agent") first ??= at;
  });
  return first;
}

function open(engine: Engine) {
  const { store } = engine;
  const now = store.now();
  for (const item of [...queue].sort((a, b) => b.minutes_ago - a.minutes_ago)) {
    const start = now - item.minutes_ago * MINUTE;
    const conv = store.createConversation(item.name, email(item.name), start).id;
    const ticket = store.createTicket(conv, { reason: item.reason, priority: item.priority, category: item.category, summary: "" }, start + 3 * SECOND).id;
    if (item.order) store.updateConversation(conv, { verified_email: email(item.name), verified_until: iso(now + 8 * HOUR) });
    engine.router.assign(ticket);
    const first = turns(store, conv, item.turns, start, now, item.category, store.ticket(ticket)!.assignee ?? "");
    if (first !== null) {
      store.updateTicket(ticket, { status: "in_progress", first_agent_reply_at: iso(first) });
      engine.promises.replied(ticket, store.thread(conv).filter((m) => m.role === "agent").at(-1)!);
    }
    if (item.order) {
      const quote = engine.orders.quote(store.get("conversations", conv)!, item.order, "refund", { reason: "damaged", items: [0] });
      engine.orders.confirm(store.get("conversations", conv)!, quote.id);
    }
    store.updateConversation(conv, { status: "escalated", intent: item.category }, start);
  }
}

/** A checkout outage that began in the last hour and a half. */
function outage(engine: Engine) {
  const { store } = engine;
  const now = store.now();
  spike.forEach((text, i) => {
    const start = now - (95 - i * 10) * MINUTE;
    const name = names[(i * 3 + 1) % names.length];
    const conv = store.createConversation(name, email(name), start).id;
    const handed = i % 3 !== 2;
    const answer = handed ? "I've passed this to a billing specialist." : "If a payment fails, check the card details with your bank or try another payment method.";
    turns(store, conv, [["user", text], ["assistant", answer]], start, now, "billing");
    store.updateConversation(conv, { intent: "billing", status: "bot_active" }, start);
    if (!handed) return;
    const reason = "Needs manual action (damage, billing error or claim)";
    engine.router.assign(store.createTicket(conv, { reason, priority: "normal", category: "billing", summary: "" }, start + 3 * SECOND).id);
    store.updateConversation(conv, { status: "escalated" }, start);
  });
}
