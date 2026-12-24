import raw from "../generated/data.json";

export type Priority = "low" | "normal" | "high" | "urgent";
export interface Chunk { id: string; source: string; title: string; text: string }
export interface Limits {
  auto_refund: number; auto_refund_30d: number; agent_refund: number;
  change_window_minutes: number; claim_days: number; claim_days_rewards: number;
}
export interface Topic {
  intent: string; weight: number; promise: string | null; questions: string[]; reply: string; reason: string | null;
  priority: Priority; agent: string[]; unhappy: number;
}
export interface Live {
  name: string; minutes_ago: number; category: string; priority: Priority; reason: string;
  turns: ["user" | "assistant" | "agent", string][]; order: string | null;
}
export interface Address { line1: string; city: string; region: string; postcode: string }

interface Data {
  company: string; threshold: number; topK: number; intentWeight: number;
  articles: Chunk[]; cases: [string, string][]; stopwords: string[];
  classifier: { labels: string[]; texts: string[]; mix: number[][]; intercept: number[] };
  intents: Record<string, string>;
  rules: Record<string, [string, number][]>;
  negative: string; needsAction: string; orderId: string;
  offers: ["cancel_order" | "change_address" | "refund", string | null, string][];
  intentSources: Record<string, string[]>;
  sensitive: string[]; smallTalk: Record<string, string>;
  private: [string, boolean, string][]; greeting: string; unsure: string[]; notAQuestion: string[];
  gapDays: number; gapChats: number; same: number; covered: number;
  incident: { windowMinutes: number; baselineMinutes: number; minChats: number; chance: number; every: number; skip: string[]; holding: string };
  actions: { codeMinutes: number; codeAttempts: number; sendsPerOrder: number; verifiedMinutes: number; quoteMinutes: number; titles: Record<string, string> };
  promises: {
    patterns: Record<"cue" | "not" | "span" | "day" | "date" | "past" | "clock" | "bare" | "part", string>;
    numbers: Record<string, number>; minutes: Record<string, number>; parts: Record<string, number>;
    weekdays: string[]; months: string[]; dayEnd: number; sameThought: number; furthestDays: number;
  };
  limits: Limits;
  weight: Record<Priority, number>;
  presenceSeconds: number; sessionHours: number;
  sla: { zone: string; holidays: [number, number][]; hours: Record<string, [number, number]>; reply: Record<Priority, number>; resolve: Record<Priority, number> };
  orders: {
    id: string; customer: string; email: string; status: string; placed_minutes_ago: number; delivered_minutes_ago?: number;
    carrier?: string; tracking?: string; eta?: string | null; rewards?: boolean;
    items: { name: string; price: number }[]; address: Address; payments: number[];
  }[];
  seed: { names: string[]; staff: [string, "agent" | "lead", string[], number][]; history: Topic[]; spike: string[]; queue: Live[] };
  quality: unknown;
}

/** Written by `python -m demo.export` from the server's own code and content. */
export const data = raw as unknown as Data;
