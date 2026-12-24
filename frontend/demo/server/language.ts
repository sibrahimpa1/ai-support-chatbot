/** Reading a message and finding the article for it, without the embedding model.
 *  Mirrors intents.py, intent_model.py, knowledge_base.py and similarity.py. */
import { data, type Chunk } from "./data";
import { count, regex, round, strip } from "./python";

const STOPWORDS = new Set(data.stopwords);

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOPWORDS.has(t) && t.length > 1).map(stem);
}

function stem(token: string): string {
  if (token.endsWith("ally") && token.length > 6) return token.slice(0, -2);
  for (const suffix of ["ing", "ed", "es", "s"]) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      const short = token.slice(0, -suffix.length);
      const last = short.at(-1)!;
      return short.length > 3 && last === short.at(-2) && !"lsz".includes(last) ? short.slice(0, -1) : short;
    }
  }
  return token;
}

// Intent -----------------------------------------------------------------------

export interface Reading {
  intent: string;
  confidence: number;
  sentiment: number;
  order_ids: string[];
  needs_action: boolean;
  scores: Record<string, number>;
}

const RULES = Object.entries(data.rules).map(([intent, rules]) => ({ intent, rules: rules.map(([p, w]) => ({ test: regex(p), w })) }));
const NEGATIVE = regex(data.negative, "g");
const NEEDS_ACTION = regex(data.needsAction);
const ORDER_ID = regex(data.orderId, "gi");

export const orderIds = (text: string) => [...text.matchAll(ORDER_ID)].map((m) => `FW-${m[1]}`);
export const wantsHuman = (r: Reading) => r.intent === "human_handoff" || (r.scores.human_handoff ?? 0) >= 3;

/** The rules always read mood, a request for a person and problems only a person can fix. The classifier picks the topic. */
export function read(text: string): Reading {
  const lowered = strip(text.toLowerCase());
  const scores: Record<string, number> = {};
  for (const { intent, rules } of RULES) {
    const score = rules.reduce((sum, r) => sum + (r.test.test(lowered) ? r.w : 0), 0);
    if (score) scores[intent] = score;
  }
  const [intent, confidence] = classify(text);
  return {
    intent,
    confidence: round(confidence, 3),
    sentiment: -Math.min(1, 0.35 * count(lowered, NEGATIVE) + 0.1 * Math.min(lowered.split("!").length - 1, 3)),
    order_ids: orderIds(text),
    needs_action: NEEDS_ACTION.test(lowered),
    scores,
  };
}

type Counts = Map<string, number>;
const add = (counts: Counts, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

function words(text: string): Counts {
  const found = text.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  const counts: Counts = new Map();
  for (const w of found) add(counts, w);
  for (let i = 1; i < found.length; i++) add(counts, `${found[i - 1]} ${found[i]}`);
  return counts;
}

function letters(text: string): Counts {
  const counts: Counts = new Map();
  for (const word of text.toLowerCase().split(/\s+/)) {
    if (!word) continue;
    const padded = [" ", ...word, " "];
    for (let n = 3; n <= 5; n++) {
      add(counts, padded.slice(0, n).join(""));
      for (let at = 1; at + n <= padded.length; at++) add(counts, padded.slice(at, at + n).join(""));
      if (padded.length <= n) break; // A short word counts once, not once per length.
    }
  }
  return counts;
}

/** TF-IDF with logarithmic counts and unit length, as scikit-learn computes it. */
class Tfidf {
  private idf = new Map<string, number>();
  constructor(private split: (text: string) => Counts, texts: string[]) {
    const seen: Counts = new Map();
    for (const t of texts) for (const term of split(t).keys()) add(seen, term);
    for (const [term, n] of seen) this.idf.set(term, Math.log((1 + texts.length) / (1 + n)) + 1);
  }
  row(text: string): Map<string, number> {
    const row = new Map<string, number>();
    let length = 0;
    for (const [term, n] of this.split(text)) {
      const idf = this.idf.get(term);
      if (idf === undefined) continue;
      const value = (Math.log(n) + 1) * idf;
      row.set(term, value);
      length += value * value;
    }
    length = Math.sqrt(length);
    if (length) for (const [term, value] of row) row.set(term, value / length);
    return row;
  }
}

const model = (() => {
  const { texts, mix, intercept, labels } = data.classifier;
  const parts = [words, letters].map((split) => {
    const tfidf = new Tfidf(split, texts);
    const weights = new Map<string, Float64Array>();
    texts.forEach((text, i) => {
      for (const [term, value] of tfidf.row(text)) {
        let w = weights.get(term);
        if (!w) weights.set(term, (w = new Float64Array(labels.length)));
        for (let k = 0; k < w.length; k++) w[k] += value * mix[i][k];
      }
    });
    return { tfidf, weights };
  });
  return { parts, intercept, labels };
})();

export function probabilities(text: string): number[] {
  const scores = [...model.intercept];
  for (const { tfidf, weights } of model.parts)
    for (const [term, value] of tfidf.row(text)) weights.get(term)!.forEach((w, k) => (scores[k] += value * w));
  const top = Math.max(...scores);
  const powers = scores.map((s) => Math.exp(s - top));
  const total = powers.reduce((a, b) => a + b, 0);
  return powers.map((p) => p / total);
}

function classify(text: string): [string, number] {
  const p = probabilities(text);
  const best = p.indexOf(Math.max(...p));
  return [model.labels[best], p[best]];
}

// Articles ---------------------------------------------------------------------

export interface Hit { chunk: Chunk; score: number }

/** Okapi BM25 over the articles. Titles count double. */
export class Retriever {
  private docs: { length: number; tf: Counts }[];
  private average: number;
  private idf = new Map<string, number>();
  constructor(readonly chunks: Chunk[]) {
    const seen: Counts = new Map();
    this.docs = chunks.map((c) => {
      const tokens = tokenize(`${c.title} ${c.title} ${c.text}`);
      const tf: Counts = new Map();
      for (const t of tokens) add(tf, t);
      for (const t of tf.keys()) add(seen, t);
      return { length: tokens.length, tf };
    });
    this.average = this.docs.reduce((a, d) => a + d.length, 0) / Math.max(chunks.length, 1);
    for (const [t, f] of seen) this.idf.set(t, Math.log(1 + (chunks.length - f + 0.5) / (f + 0.5)));
  }
  search(query: string, top = 4, boost: string[] = []): Hit[] {
    const terms = tokenize(query);
    const hits: Hit[] = [];
    this.chunks.forEach((chunk, i) => {
      const { length, tf } = this.docs[i];
      let score = 0;
      for (const term of terms) {
        const n = tf.get(term);
        if (n) score += this.idf.get(term)! * ((n * 2.5) / (n + 1.5 * (1 - 0.75 + (0.75 * length) / this.average)));
      }
      if (score > 0) hits.push({ chunk, score: boost.includes(chunk.id.split("#")[0]) ? score * 1.6 : score });
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, top);
  }
}

// Similar questions ---------------------------------------------------------------

/** A unit vector of hashed words, holding only the entries that are not zero. */
export type Vector = Map<number, number>;
const cache = new Map<string, Vector>();

export function vector(text: string): Vector {
  let v = cache.get(text);
  if (!v) {
    v = new Map();
    for (const term of tokenize(text)) {
      let hash = 0;
      for (let i = Math.min(term.length, 12) - 1; i >= 0; i--) hash = (hash * 31 + term.charCodeAt(i)) % 1024;
      v.set(hash, (v.get(hash) ?? 0) + 1);
    }
    v = unit(v);
    if (cache.size > 5000) cache.clear();
    cache.set(text, v);
  }
  return v;
}

function unit(v: Vector): Vector {
  const length = Math.sqrt([...v.values()].reduce((a, x) => a + x * x, 0));
  return length ? new Map([...v].map(([i, x]) => [i, x / length])) : v;
}

export function dot(a: Vector, b: Vector): number {
  if (a.size > b.size) [a, b] = [b, a];
  let sum = 0;
  for (const [i, x] of a) sum += x * (b.get(i) ?? 0);
  return sum;
}

export function sum(vectors: Vector[]): Vector {
  const total: Vector = new Map();
  for (const v of vectors) for (const [i, x] of v) total.set(i, (total.get(i) ?? 0) + x);
  return total;
}
export const centroid = (vectors: Vector[]) => unit(sum(vectors));

/** Average-link clustering: the steps of SciPy's nearest-neighbour chain and scikit-learn's cut,
 *  so equally good groupings come out the same way too. */
export function cluster(vectors: Vector[], threshold: number): number[][] {
  const n = vectors.length;
  if (n < 2) return vectors.map((_, i) => [i]);
  const d = vectors.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) d[i][j] = d[j][i] = Math.max(0, 1 - Math.fround(dot(vectors[i], vectors[j])));

  const size = new Array<number>(n).fill(1);
  const merges: { x: number; y: number; at: number }[] = [];
  const chain: number[] = [];
  for (let k = 0; k < n - 1; k++) {
    if (!chain.length) chain.push(size.findIndex((s) => s > 0));
    let x: number, y: number, nearest: number;
    for (;;) {
      x = chain.at(-1)!;
      y = chain.length > 1 ? chain.at(-2)! : -1;
      nearest = y >= 0 ? d[x][y] : Infinity;
      for (let i = 0; i < n; i++) if (size[i] && i !== x && d[x][i] < nearest) [nearest, y] = [d[x][i], i];
      if (chain.length > 1 && y === chain.at(-2)) break;
      chain.push(y);
    }
    chain.length -= 2;
    if (x > y) [x, y] = [y, x];
    const [nx, ny] = [size[x], size[y]];
    merges.push({ x, y, at: nearest });
    size[x] = 0;
    size[y] = nx + ny;
    for (let i = 0; i < n; i++) if (size[i] && i !== y) d[i][y] = d[y][i] = (nx * d[i][x] + ny * d[i][y]) / (nx + ny);
  }
  merges.sort((a, b) => a.at - b.at);

  const parent = Array.from({ length: 2 * n - 1 }, (_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const children = merges.map(({ x, y }, k) => {
    const pair = [root(x), root(y)].sort((a, b) => a - b);
    parent[pair[0]] = parent[pair[1]] = n + k;
    return pair;
  });
  const heap = [-(2 * n - 2)];
  const cuts = merges.filter((m) => m.at >= 1 - threshold).length;
  for (let k = 0; k < cuts; k++) {
    const [a, b] = children[-heap[0] - n];
    heap.push(-a);
    up(heap, heap.length - 1);
    if (heap[0] < -b) {
      heap[0] = -b;
      down(heap);
    }
  }
  const leaves = (node: number): number[] => (node < n ? [node] : children[node - n].flatMap(leaves));
  const label = new Array<number>(n);
  heap.forEach((node, i) => leaves(-node).forEach((leaf) => (label[leaf] = i)));
  const groups = new Map<number, number[]>();
  label.forEach((l, i) => groups.set(l, [...(groups.get(l) ?? []), i]));
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

// Python's heapq, whose order of the remaining entries decides the labels.
function up(heap: number[], at: number, from = 0) {
  const item = heap[at];
  while (at > from) {
    const above = (at - 1) >> 1;
    if (item >= heap[above]) break;
    heap[at] = heap[above];
    at = above;
  }
  heap[at] = item;
}
function down(heap: number[]) {
  const item = heap[0];
  let at = 0;
  for (let child = 1; child < heap.length; child = 2 * at + 1) {
    if (child + 1 < heap.length && !(heap[child] < heap[child + 1])) child++;
    heap[at] = heap[child];
    at = child;
  }
  heap[at] = item;
  up(heap, at);
}
