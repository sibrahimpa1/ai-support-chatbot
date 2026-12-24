/** Holds the in-browser server to recordings of the real one (`python -m demo.record`). */
import { describe, expect, it } from "vitest";
import { addMinutes, minutesBetween } from "../server/clock";
import { data } from "../server/data";
import { withoutPrivateData } from "../server/knowledge";
import { cluster, probabilities, read, Retriever, vector, wantsHuman } from "../server/language";
import { evaluate, type Order } from "../server/orders";
import { find, label } from "../server/promises";
import { Random } from "../server/python";
import { Server } from "../server/routes";
import type { Machine } from "../server/store";

const files = import.meta.glob<string>("../generated/{functions,policy}.json", { query: "?raw", import: "default", eager: true });
const recorded = import.meta.glob<string>("../generated/transcripts/*.json", { query: "?raw", import: "default", eager: true });
const load = (name: string) => JSON.parse(files[`../generated/${name}.json`]);

/** A transcript's clock and counted ids, the same as the recorder's. */
class Fixed implements Machine {
  private ids = 0;
  spent = 0;
  constructor(private at: number) {}
  tick(us: number) {
    this.at += us;
    this.spent += us;
  }
  private next = () => ++this.ids;
  now = () => this.at;
  ms = () => this.spent / 1000;
  hex = (bytes: number) => this.next().toString(16).padStart(2 * bytes, "0");
  secret = () => `token-${this.next()}`;
  below = (n: number) => (this.next() * 7919) % n;
}

type Step = [wait: number, method: string, path: string, body: unknown, token: string | null, status: number, reply: unknown];

describe("replies of the recorded server", () => {
  it.each(Object.keys(recorded).map((file) => [file.split("/").at(-1)!.replace(".json", ""), file]))("%s", (_, file) => {
    const { start, sample, steps } = JSON.parse(recorded[file]) as { start: number; sample: boolean; steps: Step[] };
    const machine = new Fixed(start);
    const server = new Server(machine, sample);
    steps.forEach(([wait, method, path, body, token, status, reply], i) => {
      machine.tick(wait);
      const got = server.call(method, path, body, token);
      const what = `step ${i}: ${method} ${path} ${JSON.stringify(body)}`;
      expect(got.status, `${what} -> ${JSON.stringify(got.body)}`).toBe(status);
      const detail = (reply as { detail?: unknown } | null)?.detail;
      // Validation errors list the bad fields. The app shows its own words for those.
      if (Array.isArray(detail)) expect(Array.isArray((got.body as { detail: unknown }).detail), what).toBe(true);
      else expect(JSON.parse(JSON.stringify(got.body)), what).toEqual(reply);
    });
  });
});

describe("single functions", () => {
  const f = load("functions");
  it("reads every question the same way and finds the same articles", () => {
    const articles = new Retriever(data.articles);
    for (const [text, intent, confidence, sentiment, order_ids, needs_action, human, odds, hits] of f.read) {
      const got = read(text);
      expect({ ...got, scores: 0, human: wantsHuman(got) }, text).toEqual({ intent, confidence, sentiment: expect.closeTo(sentiment, 12), order_ids, needs_action, scores: 0, human });
      probabilities(text).forEach((p, i) => expect(Math.abs(p - odds[i]), text).toBeLessThan(1e-9));
      const found = articles.search(text, 4, data.intentSources[intent]);
      expect(found.map((h) => h.chunk.id), text).toEqual(hits.map((h: [string, number]) => h[0]));
      found.forEach((h, i) => expect(Math.abs(h.score - hits[i][1]), text).toBeLessThan(1e-9));
    }
  });
  it("groups similar questions the same way", () => {
    for (const [texts, groups] of f.clusters) expect(cluster(texts.map(vector), data.same)).toEqual(groups);
  });
  it("counts opening hours the same way", () => {
    for (const [start, end, minutes, due, between] of f.sla) {
      expect(addMinutes(start, minutes)).toBe(due);
      expect(Math.abs(minutesBetween(start, end) - between)).toBeLessThan(1e-6);
    }
  });
  it("reads the same promises", () => {
    for (const [now, text, expected] of f.promises) {
      const found = find(text, now);
      expect(found && [found.text, found.due, label(found.due, now)], `${new Date(now / 1000).toISOString()} ${text}`).toEqual(expected);
    }
  });
  it("removes private data the same way", () => {
    for (const [text, clean] of f.private) expect(withoutPrivateData(text, "Jordan Lee")).toBe(clean);
  });
  it("draws the same random numbers", () => {
    const r = new Random(7);
    const times = <T,>(n: number, draw: () => T) => Array.from({ length: n }, draw);
    const range = (n: number) => Array.from({ length: n }, (_, i) => i);
    expect([
      ...times(5, () => r.random()), ...times(5, () => r.triangular(0, 30, 0)), ...times(5, () => r.gauss(1400, 350)), ...times(5, () => r.uniform(4, 20)),
      ...times(50, () => r.choice(range(97))), ...times(20, () => r.weighted(range(5), [1, 2, 3, 4, 5])),
    ]).toEqual(f.random);
  });
  it("applies the refund and order rules the same way", () => {
    const [now, rows] = load("policy");
    for (const [kind, order, params, facts, decision] of rows) {
      const { refunded_30d, claimed_items, duplicate_claimed, ...rest } = facts;
      const got = evaluate(kind, order as Order, params, {
        ...rest, limits: data.limits, now, refunded30d: refunded_30d, claimed: new Set(claimed_items), duplicateClaimed: duplicate_claimed,
      });
      expect(got, JSON.stringify([kind, order, params, facts])).toEqual(decision);
    }
  });
});
