/** Times as the server writes them, and reply targets in opening hours (sla.py).
 *  An instant is a whole number of microseconds, the precision Python has. */
import { data, type Priority } from "./data";
import { round } from "./python";
import type { TicketRow } from "./store";

export const SECOND = 1e6;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const iso = (at: number) => new Date(Math.floor(at / SECOND) * 1000).toISOString().replace(".000Z", "+00:00");
export const parse = (text: string) => Date.parse(text) * 1000;

const { zone, hours, holidays, reply: REPLY, resolve: RESOLVE } = data.sla;
export { REPLY };
const local = new Intl.DateTimeFormat("en-US", {
  timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
});

/** The local date and clock of an instant, written as if it were UTC. */
export function wall(at: number): number {
  const p = Object.fromEntries(local.formatToParts(at / 1000).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) * 1000;
}
/** "Tuesday, December 22", in the shop's zone. */
export const longDate = (at: number) => new Date(at / 1000).toLocaleDateString("en-US", { timeZone: zone, weekday: "long", month: "long", day: "numeric" });
export const dateOf = (at: number) => Math.floor(wall(at) / DAY);

/** The instant at which the local clock shows `minutes` after midnight on that date. */
export function instant(date: number, minutes: number): number {
  const shown = date * DAY + minutes * MINUTE;
  const guess = shown - (wall(shown) - shown);
  const at = shown - (wall(guess) - guess);
  // An hour that the clock change skips is read with the time before it, like Python does.
  return wall(at) === shown ? at : guess;
}

const known = new Map<number, [number, number] | null>();
export function opening(date: number): [number, number] | null {
  let found = known.get(date);
  if (found === undefined) {
    const day = new Date(date * 86400000);
    const span = hours[(day.getUTCDay() + 6) % 7]; // Monday = 0
    const closed = !span || holidays.some(([m, d]) => m === day.getUTCMonth() + 1 && d === day.getUTCDate());
    found = closed ? null : [instant(date, span[0]), instant(date, span[1])];
    known.set(date, found);
  }
  return found;
}

export const closing = (date: number) => opening(date)?.[1];

export function isOpen(at: number): boolean {
  const span = opening(dateOf(at));
  return span !== null && span[0] <= at && at < span[1];
}

function nextOpening(at: number): number {
  for (let date = dateOf(at); ; date++) {
    const span = opening(date);
    if (span && at < span[1]) return Math.max(at, span[0]);
  }
}

export function addMinutes(start: number, minutes: number): number {
  let left = Math.round(minutes * MINUTE);
  let at = nextOpening(start);
  for (;;) {
    const closes = opening(dateOf(at))![1];
    if (at + left <= closes) return at + left;
    left -= closes - at;
    at = nextOpening(closes);
  }
}

/** Opening minutes from a to b, negative when b is earlier. */
export function minutesBetween(a: number, b: number): number {
  if (b < a) return -minutesBetween(b, a);
  let total = 0;
  for (let date = dateOf(a); date <= dateOf(b); date++) {
    const span = opening(date);
    if (span) total += Math.max(0, Math.min(b, span[1]) - Math.max(a, span[0]));
  }
  return total / MINUTE;
}

type Waiting = Pick<TicketRow, "status" | "first_agent_reply_at" | "resolved_at" | "created_at"> & { priority: Priority; waiting_since: string | null; promise_due: string | null };

/** What a ticket is waiting for and how long is left. */
export function state(t: Waiting, now: number) {
  if (t.status === "resolved") {
    const end = t.first_agent_reply_at ?? t.resolved_at;
    const due = addMinutes(parse(t.created_at), REPLY[t.priority]);
    return { phase: "done", due_at: iso(due), minutes_left: null, breached: end !== null && parse(end) > due, paused: false };
  }
  const [phase, since, target] = !t.first_agent_reply_at ? (["first_reply", t.created_at, REPLY] as const)
    : t.waiting_since ? (["next_reply", t.waiting_since, REPLY] as const)
    : (["resolve", t.created_at, RESOLVE] as const);
  const due = addMinutes(parse(since), target[t.priority]);
  const promised = t.promise_due && parse(t.promise_due);
  // The customer was told a time on the clock, so opening hours do not stretch it.
  if (promised && (phase === "resolve" || promised < due))
    return { phase: "promise", due_at: iso(promised), minutes_left: round((promised - now) / MINUTE), breached: promised <= now, paused: false };
  return { phase, due_at: iso(due), minutes_left: round(minutesBetween(now, due)), breached: due <= now, paused: !isOpen(now) };
}
