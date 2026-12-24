/** Notices when many customers report the same thing, and answers them together (incidents.py). */
import { iso, MINUTE, SECOND } from "./clock";
import { data } from "./data";
import { centroid, cluster, dot, vector, type Vector } from "./language";
import { cut, round } from "./python";
import { asc, conflict, desc, missing, type IncidentRow, type Store } from "./store";

const { windowMinutes, baselineMinutes, minChats, chance, every, skip, holding } = data.incident;
const ORDER: Record<string, number> = { active: 0, suggested: 1 };
const saved = (v: Vector): [number, number][] => [...v].map(([i, x]) => [i, round(x, 5)]);

/** Poisson probability of at least `count` chats when `expected` are usual. */
function chanceOf(count: number, expected: number): number {
  let term = Math.exp(-expected), total = term;
  for (let k = 1; k < count; k++) total += term *= expected / k;
  return Math.max(0, 1 - total);
}

export class Incidents {
  private scanned = -Infinity;
  constructor(private store: Store) {}

  all = () => this.store.all("incidents").filter((i) => i.status !== "dismissed")
    .sort((a, b) => (ORDER[a.status] ?? 2) - (ORDER[b.status] ?? 2) || b.id - a.id).slice(0, 50).map((i) => this.view(i));

  get(id: number): IncidentRow {
    const row = this.store.get("incidents", id);
    if (!row) throw missing("Incident not found");
    return row;
  }
  view({ vector: _, ...row }: IncidentRow) {
    const { store } = this;
    const chats = store.all("incident_chats").filter((c) => c.incident_id === row.id).sort((a, b) => desc(a.at, b.at)).map((c) => {
      const ticket = store.ticketsFor(c.conversation_id).at(-1);
      return {
        id: c.conversation_id, customer_name: store.get("conversations", c.conversation_id)!.customer_name, at: c.at, told: c.told,
        ticket_id: ticket?.id ?? null, ticket_status: ticket?.status ?? null, message: store.firstQuestion(c.conversation_id),
      };
    });
    return { ...row, chats, open_tickets: chats.filter((c) => (c.ticket_status ?? "resolved") !== "resolved").length };
  }
  /** The unresolved incident each chat belongs to. */
  byChat() {
    return new Map(this.store.all("incident_chats").flatMap((c) => {
      const { id, title, status } = this.get(c.incident_id);
      return status === "suggested" || status === "active" ? [[c.conversation_id, { id, title, status }] as const] : [];
    }));
  }

  private match(text: string, statuses: string[]): IncidentRow | undefined {
    let best: IncidentRow | undefined, top = -Infinity;
    for (const row of this.store.all("incidents").filter((i) => statuses.includes(i.status))) {
      const score = dot(new Map(row.vector), vector(text));
      if (score > top) [best, top] = [row, score];
    }
    return top >= data.same ? best : undefined;
  }

  /** Looks for a spike, at most every few seconds. */
  scan(force = false) {
    const now = this.store.now();
    if (!force && now - this.scanned < every * SECOND) return;
    this.scanned = now;
    const start = iso(now - (windowMinutes + baselineMinutes) * MINUTE);
    const since = iso(now - windowMinutes * MINUTE);
    const rows = this.store.all("conversations")
      .filter((c) => c.created_at >= start && !skip.includes(c.intent ?? "other"))
      .sort((a, b) => asc(a.created_at, b.created_at))
      .map((c) => ({ id: c.id, intent: c.intent, at: c.created_at, text: this.store.firstQuestion(c.id) ?? "" }))
      .filter((r) => r.text);
    // Chats that joined a spike we already know.
    const left = rows.filter((r) => {
      if (r.at < since || this.store.get("incident_chats", r.id)) return false;
      const known = this.match(r.text, ["suggested", "active"]);
      if (known) this.link(known.id, r.id, r.at);
      return !known;
    });
    if (left.length < minChats) return;
    const vectors = left.map((r) => vector(r.text));
    const past = rows.filter((r) => r.at < since).map((r) => vector(r.text));
    for (const group of cluster(vectors, data.same)) {
      if (group.length < minChats) break;
      const centre = centroid(group.map((i) => vectors[i]));
      const usual = past.filter((v) => dot(v, centre) >= data.same).length;
      // Never assume "zero": a topic nobody asked about before still gets a small rate.
      const expected = Math.max(usual, 1) * (windowMinutes / baselineMinutes);
      if (chanceOf(group.length, expected) > chance || this.recentlyClosed(centre, since)) continue;
      const near = group.map((i) => Math.fround(dot(vectors[i], centre)));
      const middle = left[group[near.indexOf(Math.max(...near))]];
      this.store.tx(() => {
        const id = this.add(cut(middle.text, 80), holding, { topic: middle.intent, vector: saved(centre), expected: round(expected, 2) });
        for (const i of group) this.link(id, left[i].id, left[i].at);
      });
    }
  }
  private add(title: string, reply: string, extra: Partial<IncidentRow>): number {
    const id = this.store.nextId("incidents");
    this.store.put("incidents", id, {
      topic: null, vector: [], expected: null, ...extra, id, title, status: "suggested", reply, resolution: "", detected_at: this.store.stamp(),
      opened_at: null, opened_by: null, closed_at: null, closed_by: null,
    });
    return id;
  }
  private recentlyClosed = (centre: Vector, since: string) => this.store.all("incidents")
    .some((i) => (i.status === "dismissed" || i.status === "resolved") && (i.closed_at ?? "") >= since && dot(new Map(i.vector), centre) >= data.same);
  private link(incident_id: number, conversation_id: string, at: string, told = 0) {
    if (!this.store.get("incident_chats", conversation_id)) this.store.put("incident_chats", conversation_id, { conversation_id, incident_id, at, told });
  }

  /** The reply for a new chat about a known problem. Given once: a customer who writes again gets the normal treatment. */
  holdingReply(convId: string, text: string): string | null {
    const incident = this.match(text, ["active"]);
    if (!incident || this.store.get("incident_chats", convId)) return null;
    this.link(incident.id, convId, this.store.stamp(), 1);
    return incident.reply;
  }

  private move(id: number, allowed: string, fields: Partial<IncidentRow>): IncidentRow {
    const row = this.get(id);
    if (row.status !== allowed) throw conflict(`This incident is already ${row.status}`);
    this.store.patch("incidents", id, fields);
    return this.get(id);
  }
  /** Writes to every linked chat once, as the person who decided it. */
  private tell(id: number, text: string, by: string, onlyNew: boolean): number {
    const { store } = this;
    const linked = store.all("incident_chats").filter((c) => c.incident_id === id);
    const rows = linked.filter((c) => !onlyNew || !c.told);
    for (const { conversation_id } of rows) {
      const message = store.addMessage(conversation_id, "agent", text, { author: by });
      const ticket = store.openTicketFor(conversation_id);
      if (ticket && !ticket.first_agent_reply_at) store.updateTicket(ticket.id, { first_agent_reply_at: message.created_at });
    }
    for (const c of linked) store.patch("incident_chats", c.conversation_id, { told: 1 });
    return rows.length;
  }

  /** Opens an incident before customers notice it. */
  report = (title: string, reply: string, by: string) => this.store.tx(() => this.open(this.add(title, reply, { vector: saved(vector(title)) }), title, reply, by));
  open = (id: number, title: string, reply: string, by: string) => this.store.tx(() => {
    const row = this.move(id, "suggested", { status: "active", title, reply, opened_by: by, opened_at: this.store.stamp() });
    this.store.log(by, "incident.opened", title, `wrote to ${this.tell(id, reply, by, true)} customers`);
    return this.view(row);
  });
  edit = (id: number, reply: string, by: string) => this.store.tx(() => {
    const row = this.move(id, "active", { reply });
    this.store.log(by, "incident.edited", row.title, reply);
    return this.view(row);
  });
  dismiss = (id: number, by: string) => this.store.tx(() => {
    const row = this.move(id, "suggested", { status: "dismissed", closed_by: by, closed_at: this.store.stamp() });
    for (const c of this.store.all("incident_chats")) if (c.incident_id === id) this.store.remove("incident_chats", c.conversation_id);
    this.store.log(by, "incident.dismissed", row.title);
  });
  /** Tells everyone it is fixed. Returns the tickets that are still open. */
  resolve = (id: number, message: string, by: string) => this.store.tx(() => {
    const row = this.move(id, "active", { status: "resolved", resolution: message, closed_by: by, closed_at: this.store.stamp() });
    this.store.log(by, "incident.resolved", row.title, `wrote to ${this.tell(id, message, by, false)} customers`);
    const view = this.view(row);
    return { view, open: view.chats.filter((c) => (c.ticket_status ?? "resolved") !== "resolved").map((c) => c.ticket_id!) };
  });
}
