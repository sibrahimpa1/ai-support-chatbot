/** Who gets a ticket (routing.py): skill first, then the lightest load, then whoever waited longest. */
import { iso, SECOND } from "./clock";
import { data, type Priority } from "./data";
import { asc, type Candidate, type Staff, type Store, type Ticket } from "./store";

interface Presence { ticket_id: number; staff_id: number; typing: boolean; seen_at: string }

function rank(ticket: Ticket, people: Staff[], load: Map<number, number>): Candidate[] {
  const cost = data.weight[ticket.priority];
  const person = new Map(people.map((p) => [p.id, p]));
  const rows = people.map((p) => {
    const used = load.get(p.id) ?? 0;
    const skilled = p.skills.includes(ticket.category ?? "");
    const fits = p.status === "available" && (!used || used + cost <= p.capacity); // An urgent ticket counts double, but one always fits.
    const why = p.status !== "available" ? "Away" : fits ? `${skilled ? "Has the skill" : "Other skills"}, load ${used} of ${p.capacity}` : `Full, ${used} of ${p.capacity}`;
    return { staff_id: p.id, name: p.name, fits, skilled, load: used, why };
  });
  const share = (r: Candidate) => r.load / Math.max(person.get(r.staff_id)!.capacity, 1);
  const last = (r: Candidate) => person.get(r.staff_id)!.last_assigned_at ?? "";
  return rows.sort((a, b) => Number(b.fits) - Number(a.fits) || Number(b.skilled) - Number(a.skilled) || share(a) - share(b) || asc(last(a), last(b)) || a.staff_id - b.staff_id);
}

export class Router {
  /** Heartbeats live in this tab only. */
  private presence = new Map<string, Presence>();
  constructor(private store: Store) {}

  loads(): Map<number, number> {
    const load = new Map<number, number>();
    for (const t of this.store.all("tickets"))
      if (t.status !== "resolved" && t.assignee_id !== null) load.set(t.assignee_id, (load.get(t.assignee_id) ?? 0) + data.weight[t.priority as Priority]);
    return load;
  }

  /** Gives an unowned ticket to the best person, or leaves it queued when nobody fits. */
  assign(id: number): boolean {
    const { store } = this;
    return store.tx(() => {
      const ticket = store.ticket(id);
      if (!ticket || ticket.assignee_id || ticket.status === "resolved") return false;
      const considered = rank(ticket, store.all("staff"), this.loads());
      let best = considered.find((r) => r.fits);
      // Someone without the skill only gets it when waiting would be worse.
      if (best && !best.skilled && ticket.priority !== "high" && ticket.priority !== "urgent" && considered.some((r) => r.skilled)) best = undefined;
      const routing = { by: "routing", considered };
      if (!best) {
        if (JSON.stringify(ticket.routing) !== JSON.stringify(routing)) store.patch("tickets", id, { routing });
        return false;
      }
      store.updateTicket(id, { assignee_id: best.staff_id, assignee: best.name, routing });
      store.patch("staff", best.staff_id, { last_assigned_at: store.stamp() });
      return true;
    });
  }

  /** Hands out queued tickets, the one due soonest first. */
  drain() {
    const waiting = this.store.listTickets("active").filter((t) => !t.assignee_id).map((t) => ({ id: t.id, due: this.store.dueAt(t) }));
    for (const t of waiting.sort((a, b) => asc(a.due, b.due))) this.assign(t.id);
  }

  /** A person decided: record that instead of a ranking. */
  give(id: number, person: Staff | null, by: string, expected: number | null = null) {
    this.store.updateTicket(id, { assignee_id: person?.id ?? null, assignee: person?.name ?? null, routing: { by, considered: [] } }, expected);
  }

  /** Going away returns tickets nobody has answered yet. Coming back takes from the queue. */
  setStatus(person: Staff, status: Staff["status"]): number {
    const { store } = this;
    return store.tx(() => {
      store.patch("staff", person.id, { status });
      const back = status === "away" ? store.all("tickets").filter((t) => t.assignee_id === person.id && t.status === "open" && !t.first_agent_reply_at) : [];
      for (const t of back) store.updateTicket(t.id, { assignee_id: null, assignee: null });
      this.drain();
      return back.length;
    });
  }

  seen(ticket_id: number, staff_id: number, typing: boolean) {
    this.presence.set(`${ticket_id}:${staff_id}`, { ticket_id, staff_id, typing, seen_at: this.store.stamp() });
    return this.present().filter((p) => p.ticket_id === ticket_id && p.staff_id !== staff_id);
  }
  left = (ticket: number, staff: number) => this.presence.delete(`${ticket}:${staff}`);
  present() {
    const since = iso(this.store.now() - data.presenceSeconds * SECOND);
    return [...this.presence.values()].filter((p) => p.seen_at >= since)
      .map(({ ticket_id, staff_id, typing }) => ({ ticket_id, staff_id, typing, name: this.store.get("staff", staff_id)!.name }));
  }
}
