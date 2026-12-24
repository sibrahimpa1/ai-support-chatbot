/** Questions the bot could not answer become articles, without breaking the ones it can (knowledge.py). */
import { DAY, iso } from "./clock";
import { data, type Chunk } from "./data";
import { cluster, dot, Retriever, sum, vector, type Hit } from "./language";
import { chars, digest, escapeRegex, regex, strip } from "./python";
import { conflict, desc, missing, refused, type Staff, type Store, type Version } from "./store";

const PRIVATE = data.private.map(([p, ignoreCase, label]) => [regex(p, ignoreCase ? "gi" : "g"), label] as const);
const GREETING = regex(data.greeting, "i");

/** Drops the greeting and anything that identifies one customer. */
export function withoutPrivateData(text: string, name = ""): string {
  text = text.replace(GREETING, "");
  for (const [pattern, label] of PRIVATE) text = text.replace(pattern, label);
  for (const part of name.split(/\s+/)) if (chars(part) > 2) text = text.replace(regex(`\\b${escapeRegex(part)}\\b`, "g"), "[name]");
  text = strip(text);
  const [first = "", ...rest] = text;
  return first.toUpperCase() + rest.join("");
}

export interface Change { id: string | null; source: string; title: string; text: string; removed?: boolean }
type Article = Chunk & { version: number; updated_at: string | null; updated_by: string | null };
interface Chat {
  id: string; csat: number | null; intent: string | null; customer_name: string; at: string; question: string; handed: boolean; bad: boolean;
  score: number; article: Article;
}

export class Knowledge {
  retriever!: Retriever;
  constructor(private store: Store, private find: (retriever: Retriever, question: string) => Hit | undefined) {
    this.reload();
  }
  /** Puts the saved articles live. */
  reload() {
    this.retriever = new Retriever(this.chunks());
  }

  // Articles ---------------------------------------------------------------------

  private latest() {
    const latest = new Map<string, Version>();
    for (const v of this.store.all("article_versions")) if (v.version > (latest.get(v.article_id)?.version ?? 0)) latest.set(v.article_id, v);
    return latest;
  }
  chunks(): Chunk[] {
    const latest = this.latest();
    const live = (c: Chunk): Chunk => {
      const v = latest.get(c.id);
      return v ? { id: c.id, source: v.source, title: v.title, text: v.text } : c;
    };
    const base = new Set(data.articles.map((c) => c.id));
    const added = [...latest.values()].filter((v) => !base.has(v.article_id)).map((v) => ({ id: v.article_id, source: v.source, title: v.title, text: v.text }));
    return [...data.articles.map(live), ...added].filter((c) => !latest.get(c.id)?.removed);
  }
  articles(): Article[] {
    const latest = this.latest();
    return this.chunks().map((c) => {
      const v = latest.get(c.id);
      return { ...c, version: v?.version ?? 1, updated_at: v?.at ?? null, updated_by: v?.by ?? null };
    });
  }
  sections = () => new Map(data.articles.map((c) => [c.source, c.id.split("#")[0]]));
  history(id: string): Version[] {
    const rows = this.store.all("article_versions").filter((v) => v.article_id === id).sort((a, b) => b.version - a.version);
    if (rows.length) return rows;
    return data.articles.filter((c) => c.id === id).map((c) => ({
      article_id: c.id, version: 1, source: c.source, title: c.title, text: c.text, removed: 0, by: "Help center files", at: null, note: "",
    }));
  }

  // Checking and publishing ----------------------------------------------------------

  private applied(change: Change): [string, Chunk[]] {
    const current = this.chunks();
    const id = change.id ?? `${this.sections().get(change.source)}#new`;
    if (change.removed) return [id, current.filter((c) => c.id !== id)];
    const next = { id, source: change.source, title: change.title, text: change.text };
    return [id, current.some((c) => c.id === id) ? current.map((c) => (c.id === id ? next : c)) : [...current, next]];
  }

  /** Asks every known question before and after the change. */
  check(change: Change, questions: string[] = []) {
    const [id, chunks] = this.applied(change);
    const candidate = new Retriever(chunks);
    const cases = [...data.cases, ...this.store.all("article_cases").map((c) => [c.question, c.article_id])];
    const broken: { question: string; before: string; after: string | null }[] = [];
    let passed = 0;
    for (const [question, expected] of cases) {
      const before = this.find(this.retriever, question);
      const after = this.find(candidate, question);
      if (after?.chunk.id === expected) passed++;
      else if (before?.chunk.id === expected) broken.push({ question, before: before.chunk.title, after: after?.chunk.title ?? null });
    }
    const targets = [...new Set(questions)].map((question) => {
      const hit = this.find(candidate, question);
      return { question, answered: hit?.chunk.id === id, article: hit?.chunk.title ?? null };
    });
    return { known: cases.length, passed, broken, targets };
  }

  /** Checks, saves a new version and puts it live. */
  publish(change: Change, by: Staff, questions: string[] = [], version: number | null = null, reason = "", action = "article.published") {
    const { store } = this;
    const history = change.id ? this.history(change.id) : [];
    if (change.id && !history.length) throw missing("Article not found");
    if (version !== null && history[0].version !== version) throw conflict(`${history[0].by} changed this article in the meantime`);
    const check = this.check(change, questions);
    const worse = check.broken.length;
    const note = strip(reason);
    if (worse && (by.role !== "lead" || !note)) throw conflict(`${worse} known question${worse > 1 ? "s" : ""} would get a worse answer`);
    const saved = store.tx(() => {
      let id = change.id;
      if (id === null) {
        const added = new Set(store.all("article_versions").map((v) => v.article_id).filter((a) => a.includes("#n")));
        id = `${this.sections().get(change.source)}#n${added.size + 1}`;
      } else if (history[0].at === null) this.save({ ...history[0], at: "" });
      const number = (history[0]?.version ?? 0) + 1;
      this.save({
        article_id: id, version: number, source: change.source, title: change.title, text: change.text, removed: Number(change.removed ?? false),
        by: by.name, at: store.stamp(), note,
      });
      if (change.removed) for (const c of store.all("article_cases")) if (c.article_id === id) store.remove("article_cases", c.question);
      for (const t of check.targets) {
        if (!t.answered) continue;
        const question = withoutPrivateData(t.question);
        store.remove("article_cases", question); // A replaced question moves to the end.
        store.put("article_cases", question, { question, article_id: id });
      }
      store.log(by.name, action, change.title, `version ${number}${worse ? `, despite ${worse} worse answers: ${note}` : ""}`);
      return { id, version: number };
    });
    this.reload();
    return { ...saved, check };
  }
  private save = (v: Version) => this.store.put("article_versions", `${v.article_id}@${v.version}`, v);

  restore(id: string, version: number, by: Staff, reason: string) {
    const old = this.history(id).find((v) => v.version === version);
    if (!old) throw missing("Version not found");
    if (old.removed) throw refused("This version is a removal. Remove the article instead.");
    return this.publish({ id, source: old.source, title: old.title, text: old.text, removed: Boolean(old.removed) }, by, [], null, reason, "article.restored");
  }
  remove(id: string, by: Staff, reason: string) {
    const current = this.chunks().find((c) => c.id === id);
    if (!current) throw missing("Article not found");
    return this.publish({ ...current, removed: true }, by, [], null, reason, "article.removed");
  }

  // Gaps ---------------------------------------------------------------------------------

  /** Groups of similar questions that ended badly, the costliest first. */
  gaps = () => this.found().map((g) => g.gap);

  private found() {
    const articles = this.articles();
    const texts = articles.map((a) => vector(`${a.title}. ${a.text}`));
    const chats = this.questions().map((c): Chat => {
      const scores = texts.map((t) => Math.fround(dot(vector(c.question), t)));
      const score = Math.max(...scores);
      return { ...c, score, article: articles[scores.indexOf(score)] };
    }).filter((c) => !((c.article.updated_at ?? "") >= c.at && c.score >= data.covered)); // From before its article was fixed.
    const hidden = this.store.all("dismissed_gaps").map((d) => vector(d.question));
    return cluster(chats.map((c) => vector(c.question)), data.same).flatMap((group) => {
      const members = group.map((i) => chats[i]);
      const unsolved = members.filter((m) => m.bad);
      if (members.length < data.gapChats || unsolved.length < 2 || unsolved.length * 3 < members.length) return [];
      const middle = typical(members);
      if (hidden.some((h) => dot(h, vector(middle.question)) >= data.same)) return [];
      return [{ gap: describe(middle, members, unsolved), members }];
    }).sort((a, b) => b.gap.unsolved - a.gap.unsolved || b.gap.chats - a.gap.chats);
  }

  /** The first real question of each recent chat, and whether the bot failed at it. */
  private questions() {
    const { store } = this;
    const since = iso(store.now() - data.gapDays * DAY);
    return store.all("conversations").reverse()
      .filter((c) => c.created_at >= since && !data.notAQuestion.includes(c.intent ?? "other") && !store.get("incident_chats", c.id))
      .sort((a, b) => desc(a.created_at, b.created_at)).slice(0, 1500)
      .map((c) => {
        const reason = store.ticketsFor(c.id)[0]?.reason ?? "";
        const handed = data.unsure.some((u) => reason.startsWith(u));
        return {
          id: c.id, csat: c.csat, intent: c.intent, customer_name: c.customer_name, at: c.created_at,
          question: store.thread(c.id).find((m) => m.role === "user" && chars(m.content) > 8)?.content ?? "",
          handed, bad: handed || (c.csat !== null && c.csat <= 2),
        };
      }).filter((c) => c.question);
  }

  /** A first version in the team's own words: the fullest reply an agent gave to this question. */
  draft(key: string) {
    const found = this.found().find((g) => g.gap.key === key);
    if (!found) throw missing("This gap is closed");
    const { gap, members } = found;
    if (gap.article) {
      const { id, source, title, text, version } = this.articles().find((a) => a.id === gap.article!.id)!;
      return { ...gap, draft: { id, source, title, text, version, author: null, replies: 0 } };
    }
    const replies = members.filter((m) => m.handed).flatMap((chat) => this.store.messages(chat.id).filter((m) => m.role === "agent")
      .map((m) => ({ text: withoutPrivateData(m.content, chat.customer_name), author: m.author })));
    const best = replies.reduce((a, r) => (chars(r.text) > chars(a.text) ? r : a), replies[0] ?? { text: "", author: null });
    const stem = data.intentSources[gap.topic]?.[0] ?? "company";
    const sections = [...this.sections()];
    const source = (sections.find(([, s]) => s === stem) ?? sections[0])[0];
    return { ...gap, draft: { id: null, source, title: `${gap.question.replace(/[?. ]+$/, "")}?`, text: best.text, version: null, author: best.author, replies: replies.length } };
  }

  dismiss(question: string, by: string) {
    this.store.put("dismissed_gaps", question, { question, by, at: this.store.stamp() });
    this.store.log(by, "gap.dismissed", question);
  }
  undismiss = (question: string) => this.store.remove("dismissed_gaps", question);
}

/** The wording closest to all the others, a real question if there is one. */
function typical(members: Chat[]): Chat {
  const wordings = [...new Map(members.map((m) => [m.question, m])).values()];
  const all = sum(wordings.map((m) => vector(m.question)));
  let best = wordings[0], top = [-1, -Infinity];
  for (const m of wordings) {
    const key = [Number(m.question.endsWith("?")), Math.fround(dot(vector(m.question), all))];
    if (key[0] > top[0] || (key[0] === top[0] && key[1] > top[1])) [best, top] = [m, key];
  }
  return best;
}

function describe(middle: Chat, members: Chat[], unsolved: Chat[]) {
  const near = middle.score >= data.covered ? middle.article : null;
  const topics = new Map<string, number>();
  for (const m of members) if (m.intent) topics.set(m.intent, (topics.get(m.intent) ?? 0) + 1);
  return {
    key: digest(middle.question).slice(0, 12),
    question: withoutPrivateData(middle.question, middle.customer_name),
    topic: [...topics].reduce((a, t) => (t[1] > a[1] ? t : a), ["other", 0])[0],
    chats: members.length, unsolved: unsolved.length, handed: members.filter((m) => m.handed).length,
    unhappy: members.filter((m) => m.csat !== null && m.csat <= 2).length,
    last_at: members.map((m) => m.at).sort().at(-1)!,
    article: near && { id: near.id, title: near.title },
    questions: [...new Set(members.map((m) => withoutPrivateData(m.question, m.customer_name)))].slice(0, 8),
    conversations: unsolved.slice(0, 5).map((m) => m.id),
  };
}
