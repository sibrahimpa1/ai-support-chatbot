import type { Sla } from "./api";

export const TOPICS: Record<string, string> = {
  order_status: "Order status",
  order_change: "Order change",
  shipping: "Shipping",
  returns_refunds: "Returns",
  billing: "Billing",
  account: "Account",
  product_info: "Products",
  store_info: "Store",
  human_handoff: "Asked for a person",
  complaint: "Complaint",
  greeting: "Greeting",
  thanks: "Thanks",
  other: "Other",
};
export const topic = (key: string | null | undefined) => (key && TOPICS[key]) || "Other";

export const REASONS = {
  damaged: "Arrived damaged",
  missing: "Item missing",
  duplicate_charge: "Charged twice",
  goodwill: "Goodwill",
} as const;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const money = (cents: number) => usd.format(cents / 100);
export const percent = (x: number | null | undefined) => (x == null ? "–" : `${Math.round(x * 100)}%`);
export const firstName = (name: string) => (name === "Website visitor" ? name : name.split(" ")[0]);
export const initials = (name: string) => name.split(" ").map((w) => w[0]).slice(0, 2).join("");

export function duration(minutes: number): string {
  const m = Math.abs(Math.round(minutes));
  if (m < 60) return `${m}m`;
  if (m < 600) return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
  return `${Math.round(m / 60)}h`;
}

/** Time left on the reply target, or how late it is. */
export function dueLabel(sla: Sla): { text: string; tone: "late" | "soon" | "calm" } {
  if (sla.phase === "done" || sla.minutes_left == null) return { text: "", tone: "calm" };
  if (sla.breached) return { text: `${duration(sla.minutes_left)} late`, tone: "late" };
  if (sla.phase === "resolve") return { text: "Waiting", tone: "calm" };
  // Promises are on the clock, not in opening hours, so days are real days.
  if (sla.phase === "promise" && sla.minutes_left >= 2880) return { text: `${Math.round(sla.minutes_left / 1440)}d`, tone: "calm" };
  return { text: duration(sla.minutes_left), tone: sla.minutes_left <= 10 ? "soon" : "calm" };
}

export function ago(iso: string): string {
  const minutes = (Date.now() - new Date(iso).getTime()) / 60000;
  if (minutes < 1) return "now";
  if (minutes < 60) return `${Math.floor(minutes)}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

export const since = (iso: string) => (ago(iso) === "now" ? "just now" : `${ago(iso)} ago`);

export const clock = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
/** Whether two moments fall on the same day for the person looking at them. */
export const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
