/** The few places where Python and JavaScript disagree: rounding, regular expressions, text length, random numbers. */

/** Rounds like Python: exact ties go to the even neighbour. */
export function round(x: number, digits = 0): number {
  const tie = x * 2 ** (digits + 1);
  if (Number.isInteger(tie) && tie % 2 !== 0) {
    const scaled = x * 10 ** digits;
    const down = Math.floor(scaled);
    return (down % 2 === 0 ? down : down + 1) / 10 ** digits;
  }
  return Number(x.toFixed(digits));
}

export const fixed = (x: number, digits: number) => round(x, digits).toFixed(digits);
export const chars = (s: string) => [...s].length;
export const cut = (s: string, n: number) => [...s].slice(0, n).join("");
export const strip = (s: string) => s.replace(/^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/g, "");

const WORD = "\\p{L}\\p{N}_";
const EDGE = `(?:(?<![${WORD}])(?=[${WORD}])|(?<=[${WORD}])(?![${WORD}]))`;

/** Compiles a Python pattern. There, \b, \w and \d know every alphabet; in JavaScript only a to z. */
export function regex(pattern: string, flags = ""): RegExp {
  let out = "";
  let inSet = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      const next = pattern[++i];
      if (next === "b" && !inSet) out += EDGE;
      else if (next === "w") out += inSet ? WORD : `[${WORD}]`;
      else if (next === "d") out += "\\p{Nd}";
      else out += c + next;
      continue;
    }
    if (c === "[") inSet = true;
    if (c === "]") inSet = false;
    out += c;
  }
  return new RegExp(out, `u${flags}`);
}

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const count = (s: string, pattern: RegExp) => [...s.matchAll(pattern)].length;

/** random.Random(seed): the same Mersenne Twister, so the sample history is the server's. */
export class Random {
  private mt = new Uint32Array(624);
  private at = 624;
  private spare: number | null = null;

  constructor(seed: number) {
    const mt = this.mt;
    mt[0] = 19650218;
    for (let i = 1; i < 624; i++) mt[i] = Math.imul(1812433253, mt[i - 1] ^ (mt[i - 1] >>> 30)) + i;
    let i = 1;
    for (let k = 0; k < 624; k++) {
      mt[i] = (mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1664525)) + seed;
      if (++i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    for (let k = 0; k < 623; k++) {
      mt[i] = (mt[i] ^ Math.imul(mt[i - 1] ^ (mt[i - 1] >>> 30), 1566083941)) - i;
      if (++i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  }

  private next(): number {
    const mt = this.mt;
    if (this.at >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.at = 0;
    }
    let y = mt[this.at++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    return (y ^ (y >>> 18)) >>> 0;
  }

  random(): number {
    const a = this.next() >>> 5;
    const b = this.next() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }

  below(n: number): number {
    const bits = 32 - Math.clz32(n);
    let r: number;
    do r = this.next() >>> (32 - bits);
    while (r >= n);
    return r;
  }

  choice<T>(items: readonly T[]): T {
    return items[this.below(items.length)];
  }

  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    const total = weights.reduce((a, b) => a + b, 0);
    const target = this.random() * total;
    let sum = 0;
    for (let i = 0; i < items.length - 1; i++) {
      sum += weights[i];
      if (target < sum) return items[i];
    }
    return items[items.length - 1];
  }

  uniform(low: number, high: number): number {
    return low + (high - low) * this.random();
  }

  triangular(low: number, high: number, mode: number): number {
    let u = this.random();
    let c = (mode - low) / (high - low);
    if (u > c) {
      u = 1 - u;
      c = 1 - c;
      [low, high] = [high, low];
    }
    return low + (high - low) * Math.sqrt(u * c);
  }

  gauss(mu: number, sigma: number): number {
    let z = this.spare;
    this.spare = null;
    if (z === null) {
      const angle = this.random() * 2 * Math.PI;
      const radius = Math.sqrt(-2 * Math.log(1 - this.random()));
      z = Math.cos(angle) * radius;
      this.spare = Math.sin(angle) * radius;
    }
    return mu + z * sigma;
  }
}

const K = (() => {
  const primes: number[] = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
  const bits = (x: number) => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
  return { round: primes.map((p) => bits(Math.cbrt(p))), start: primes.slice(0, 8).map((p) => bits(Math.sqrt(p))) };
})();

/** SHA-256 as hex. crypto.subtle only answers later, and a transaction cannot wait. */
export function digest(text: string): string {
  const data = new TextEncoder().encode(text);
  const blocks = new Uint8Array((((data.length + 8) >> 6) + 1) * 64);
  blocks.set(data);
  blocks[data.length] = 0x80;
  const view = new DataView(blocks.buffer);
  view.setUint32(blocks.length - 4, data.length * 8);
  const h = Uint32Array.from(K.start);
  const w = new Uint32Array(64);
  const turn = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let at = 0; at < blocks.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = w[i - 16] + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + w[i - 7] + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, last] = h;
    for (let i = 0; i < 64; i++) {
      const one = (last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K.round[i] + w[i]) | 0;
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [a, b, c, d, e, f, g, last] = [(one + two) | 0, a, b, c, (d + one) | 0, e, f, g];
    }
    [a, b, c, d, e, f, g, last].forEach((x, i) => (h[i] += x));
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}
