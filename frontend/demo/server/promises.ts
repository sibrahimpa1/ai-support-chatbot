/** Promises in agent replies: found, kept or missed (promises.py). */
import { closing, dateOf, DAY, instant, iso, isOpen, MINUTE, opening, parse, wall } from "./clock";
import { data } from "./data";
import { cut, regex, round, strip } from "./python";
import { conflict, missing, type Message, type PromiseRow, type Store } from "./store";

const { patterns, numbers, minutes: MINUTES, parts, weekdays, months, dayEnd, sameThought, furthestDays } = data.promises;
const RE = Object.fromEntries(Object.entries(patterns).map(([k, p]) => [k, regex(p)]));
const EACH_DAY = regex(patterns.day, "g");
const HALF_DAY = regex("\\b([aApP])\\.\\s?[mM]\\b(?:\\.(?!\\s+[A-Z]|\\s*$))?", "g");
const SENTENCE = /[^.!?\n]+(?:[.!?](?=\S)[^.!?\n]*)*[.!?]*/g;

const weekday = (date: number) => (date + 3) % 7; // Monday = 0
const mod = (a: number, n: number) => ((a % n) + n) % n;

function namedDay(words: string, today: number): number {
  if (words === "tomorrow") return today + 1;
  const monday = today - weekday(today);
  if (words.endsWith("next week")) return monday + 11;
  if (words.endsWith("week")) return today + mod(4 - weekday(today), 7);
  const wanted = weekdays.indexOf(words.split(" ").at(-1)!);
  if (wanted < 0) return today;
  if (words.startsWith("this ") && wanted === weekday(today)) return today;
  return words.startsWith("next ") ? monday + 7 + wanted : today + mod(wanted - weekday(today) - 1, 7) + 1;
}

function openDays(today: number, count: number): number {
  let day = today;
  while (count) if (opening(++day)) count--;
  return day;
}

/** Minutes after midnight. "By 5" means the afternoon and "by 9" the morning. */
function clock(sentence: string): number | null {
  const m = RE.clock.exec(sentence) ?? RE.bare.exec(sentence);
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2] ?? 0);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const half = m[3] ?? (hour >= 8 && hour <= 11 ? "am" : "pm");
  return ((hour % 12) + (half === "pm" ? 12 : 0)) * 60 + minute;
}

function calendarDay(m: RegExpExecArray, today: number): number | null {
  const year = new Date(today * 86400000).getUTCFullYear();
  const month = months.indexOf(m[1].slice(0, 3)), number = Number(m[2]);
  let day = today;
  for (const y of [year, year + 1]) {
    const at = new Date(Date.UTC(y, month, number));
    if (at.getUTCMonth() !== month || at.getUTCDate() !== number) return null;
    day = at.getTime() / 86400000;
    if (day >= today) break;
  }
  return day;
}

function dueIn(sentence: string, now: number): number | null {
  const today = dateOf(now);
  let day: number | null = null;
  const span = RE.span.exec(sentence);
  if (span && (span[1] || span[3] in MINUTES)) {
    const word = span[1] ?? "one";
    const count = numbers[word] ?? Number(word);
    if (span[3] in MINUTES) return now + count * MINUTES[span[3]] * MINUTE;
    const days = Math.trunc(count * (span[3] === "week" ? 7 : 1));
    day = span[2] ? openDays(today, Math.min(days, furthestDays)) : today + days;
  }
  if (day === null)
    for (const m of sentence.matchAll(EACH_DAY))
      if (!RE.past.test(sentence.slice(0, m.index))) {
        day = namedDay(m[1], today);
        break;
      }
  const date = day === null && RE.date.exec(sentence);
  if (date) {
    day = calendarDay(date, today);
    if (day === null) return null;
  }
  const minutes = clock(sentence) ?? parts[RE.part.exec(sentence)?.[1] ?? ""] ?? null;
  if (day === null) {
    if (minutes === null) return null;
    const due = instant(today, minutes);
    return due > now ? due : instant(today + 1, minutes);
  }
  if (minutes !== null) return instant(day, minutes);
  const due = closing(day) ?? instant(day, dayEnd);
  return due > now || day !== today ? due : instant(day, 23 * 60 + 59);
}

/** The earliest promise in a reply. Questions and refusals are not promises. */
export function find(text: string, now: number): { text: string; due: number } | null {
  let best: { text: string; due: number } | null = null;
  for (const [part] of text.replaceAll("\u2019", "'").replace(HALF_DAY, "$1m").matchAll(SENTENCE)) {
    const sentence = strip(part.replace(/\s+/g, " "));
    const low = sentence.toLowerCase();
    if (low.endsWith("?") || !RE.cue.test(low) || RE.not.test(low)) continue;
    const due = dueIn(low, now);
    if (due !== null && due > now && due <= now + furthestDays * DAY && (!best || due < best.due)) best = { text: cut(sentence, 200), due };
  }
  return best;
}

/** "today, 5 PM MT", "Thu, 12 PM MT" or "Jan 4, 5 PM MT", in the shop's time. */
export function label(due: number, now: number): string {
  const at = new Date(wall(due) / 1000);
  const away = dateOf(due) - dateOf(now);
  const name = (options: Intl.DateTimeFormatOptions) => at.toLocaleDateString("en-US", { timeZone: "UTC", ...options });
  const day = away === 0 ? "today" : away === 1 ? "tomorrow" : away === -1 ? "yesterday"
    : away > 0 && away < 7 ? name({ weekday: "short" }) : name({ month: "short", day: "numeric" });
  const hour = at.getUTCHours(), minute = at.getUTCMinutes();
  return `${day}, ${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour >= 12 ? "PM" : "AM"} MT`;
}

const answered = (row: PromiseRow, now: number) => now - parse(row.made_at) >= sameThought * MINUTE;

export class Promises {
  constructor(private store: Store) {}

  view(row: PromiseRow | undefined) {
    if (!row) return null;
    const now = this.store.now(), due = parse(row.due_at);
    return { id: row.id, by: row.by, text: row.text, due_at: row.due_at, label: label(due, now), late: due <= now };
  }

  /** What sending this text would do. */
  preview(ticket: number, text: string) {
    const now = this.store.now(), found = find(text, now), current = this.store.openPromise(ticket);
    return {
      promise: found && { text: found.text, due_at: iso(found.due), label: label(found.due, now), closed: !isOpen(found.due - MINUTE) },
      keeps: !!current && answered(current, now),
    };
  }

  /** An agent wrote. Call inside the transaction that stored the message. */
  replied(ticket: number, message: Message, keeps: boolean | null = null, track = true) {
    const { store } = this;
    const now = parse(message.created_at);
    let current = store.openPromise(ticket);
    if (current && (keeps ?? answered(current, now))) {
      this.close(current.id, "reply", message.created_at);
      current = undefined;
    }
    const found = track ? find(message.content, now) : null;
    if (!found) return;
    if (current) this.close(current.id, "moved", message.created_at);
    const id = store.nextId("promises");
    store.put("promises", id, {
      id, ticket_id: ticket, message_id: message.id, by: message.author!, text: found.text, made_at: message.created_at, due_at: iso(found.due), closed_at: null, how: null,
    });
  }
  private close(id: number, how: string, at: string) {
    this.store.patch("promises", id, { closed_at: at, how });
  }
  private get(id: number): PromiseRow {
    const row = this.store.get("promises", id);
    if (!row) throw missing("Promise not found");
    return row;
  }

  done(id: number, by: string) {
    this.store.tx(() => {
      const row = this.get(id);
      if (row.closed_at) throw conflict("This promise is already closed");
      this.close(id, "done", this.store.stamp());
      this.store.log(by, "promise.kept", `#${row.ticket_id}`);
    });
  }
  reopen(id: number, by: string) {
    this.store.tx(() => {
      const row = this.get(id);
      if (row.how !== "done" || this.store.get("tickets", row.ticket_id)!.status === "resolved" || this.store.openPromise(row.ticket_id))
        throw conflict("The ticket moved on, so this cannot be undone");
      this.restore(id);
      this.store.log(by, "promise.reopened", `#${row.ticket_id}`);
    });
  }
  private restore(id: number) {
    this.store.patch("promises", id, { closed_at: null, how: null });
  }

  resolved(ticket: number, at: string) {
    const current = this.store.openPromise(ticket);
    if (current) this.close(current.id, "resolved", at);
  }
  /** Resolving closed the last promise. Taking that back opens it again. */
  reopened(ticket: number) {
    const last = this.store.promisesOf(ticket).at(-1);
    if (last?.how === "resolved") this.restore(last.id);
  }
}

/** Promises that were due in a period, and the share kept on time. */
export function kept(store: Store, start: number, end: number) {
  const now = store.stamp();
  const rows = store.all("promises").filter((p) => p.due_at >= iso(start) && p.due_at < iso(end) && p.how !== "moved" && (p.closed_at || p.due_at <= now));
  const good = rows.filter((p) => p.closed_at && p.closed_at <= p.due_at).length;
  return { due: rows.length, kept: rows.length ? round(good / rows.length, 3) : null };
}
