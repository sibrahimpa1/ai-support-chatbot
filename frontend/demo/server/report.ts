/** Numbers for the lead (reports.py): which topics the bot solves, and where replies are late. */
import { DAY, iso, minutesBetween, parse, REPLY } from "./clock";
import { kept } from "./promises";
import { round } from "./python";
import type { Conversation, Store, TicketRow } from "./store";

/** `onTime` is null while the target has not passed and nobody replied. */
type Timed = TicketRow & { minutes: number | null; onTime: boolean | null };
const share = (part: number, whole: number) => (whole ? round(part / whole, 3) : null);

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const half = v.length >> 1;
  return v.length % 2 ? v[half] : (v[half - 1] + v[half]) / 2;
}

function summary(chats: Conversation[], tickets: Map<string, Timed>) {
  const handed = chats.flatMap((c) => tickets.get(c.id) ?? []);
  const answered = handed.filter((t) => t.minutes !== null);
  const due = handed.filter((t) => t.onTime !== null);
  const rated = chats.filter((c) => c.csat !== null);
  return {
    chats: chats.length,
    solved_by_bot: share(chats.length - handed.length, chats.length),
    first_reply: answered.length ? round(median(answered.map((t) => t.minutes!))) : null,
    on_time: share(due.filter((t) => t.onTime).length, due.length),
    helpful: share(rated.filter((c) => c.csat! >= 4).length, rated.length),
    ratings: rated.length,
  };
}

function group<T>(rows: T[], key: (row: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups];
}

export function report(store: Store, days: number) {
  const now = store.now();
  const start = now - days * DAY;
  const before = iso(now - 2 * days * DAY);
  const chats = store.all("conversations").filter((c) => c.created_at >= before).sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  const tickets = new Map<string, Timed>();
  for (const t of store.all("tickets").reverse()) {
    if (t.created_at < before) continue;
    // Opening hours only: a chat from Saturday night is not 30 hours late on Monday.
    const minutes = t.first_agent_reply_at ? minutesBetween(parse(t.created_at), parse(t.first_agent_reply_at)) : null;
    const inTime = minutesBetween(parse(t.created_at), parse(t.first_agent_reply_at ?? t.resolved_at ?? iso(now))) <= REPLY[t.priority];
    tickets.set(t.conversation_id, { ...t, minutes, onTime: inTime && minutes === null ? null : inTime });
  }
  const current = chats.filter((c) => parse(c.created_at) >= start);
  const daily = new Map(Array.from({ length: days }, (_, i) => [iso(now - (days - 1 - i) * DAY).slice(0, 10), { bot: 0, team: 0 }]));
  for (const c of current) {
    const day = daily.get(c.created_at.slice(0, 10));
    if (day) day[tickets.has(c.id) ? "team" : "bot"]++;
  }
  const due = current.flatMap((c) => tickets.get(c.id) ?? []).filter((t) => t.assignee && t.onTime !== null);
  const refunds = store.all("actions").filter((a) => a.state === "executed" && a.kind === "refund" && a.executed_at! >= iso(start));
  return {
    days,
    now: summary(current, tickets),
    before: summary(chats.filter((c) => parse(c.created_at) < start), tickets),
    daily: [...daily].map(([date, v]) => ({ date, ...v })),
    topics: group(current, (c) => c.intent || "other").map(([topic, v]) => ({ topic, ...summary(v, tickets) })).sort((a, b) => b.chats - a.chats),
    team: group(due, (t) => t.assignee!).map(([name, v]) => {
      const waits = v.flatMap((t) => t.minutes ?? []);
      return { name, tickets: v.length, first_reply: waits.length ? round(median(waits)) : null, on_time: share(v.filter((t) => t.onTime).length, v.length) };
    }).sort((a, b) => b.tickets - a.tickets),
    promises: { now: kept(store, start, now), before: kept(store, now - 2 * days * DAY, start) },
    refunds: { n: refunds.length, total: refunds.reduce((a, r) => a + r.amount, 0), automatic: refunds.filter((r) => r.decided_by === "policy").length },
  };
}
