/** The server's tables, in memory. Rows are replaced, never edited, so undoing a transaction is putting the old rows back. */
import type { Address, Limits, Priority } from "./data";
import { iso, state } from "./clock";
import { digest } from "./python";

export type Row = Record<string, unknown>;
export interface Conversation {
  id: string; customer_name: string; customer_email: string | null; status: string; intent: string | null; csat: number | null;
  created_at: string; updated_at: string; token_hash: string | null; verified_email: string | null; verified_until: string | null;
}
export interface Offer { kind: string; reason: string | null }
export interface Message {
  id: number; conversation_id: string; role: "user" | "assistant" | "agent" | "system" | "note"; content: string;
  intent: string | null; confidence: number | null; response_ms: number | null; sources: string[]; created_at: string;
  author: string | null; client_id: string | null; meta: { offer?: Offer; action_id?: string } | null;
}
export interface Candidate { staff_id: number; name: string; fits: boolean; skilled: boolean; load: number; why: string }
export interface TicketRow {
  id: number; conversation_id: string; status: "open" | "in_progress" | "resolved"; priority: Priority; category: string | null;
  reason: string; summary: string; assignee: string | null; created_at: string; first_agent_reply_at: string | null;
  resolved_at: string | null; assignee_id: number | null; routing: { by: string; considered: Candidate[] } | null; version: number;
}
export interface Ticket extends TicketRow {
  customer_name: string; customer_email: string | null; verified_email: string | null;
  last_message_id: number | null; last_customer_message: string | null; waiting_since: string | null; promise_due: string | null;
}
export interface Staff {
  id: number; name: string; email: string; role: "agent" | "lead"; skills: string[]; capacity: number;
  status: "available" | "away"; last_assigned_at: string | null;
}
export interface OrderRow {
  id: string; customer: string; email: string; status: string; items: { name: string; price: number }[]; address: Address;
  payments: number[]; refunded: number; rewards: number; carrier: string | null; tracking: string | null; eta: string | null;
  placed_at: string; delivered_at: string | null; address_changed_at: string | null; version: number;
}
export interface ActionRow {
  id: string; at: number; conversation_id: string; order_id: string; email: string; kind: string;
  params: { reason?: string; items?: number[]; amount?: number | null; address?: Address }; amount: number; state: string;
  decision: { outcome: string; amount: number; approver: string | null; rules: { label: string; ok: boolean; detail: string; blocks: boolean }[] };
  requested_by: string; requested_by_id: number | null; decided_by: string | null; note: string | null;
  before: Partial<OrderRow> | null; created_at: string; executed_at: string | null;
  /** The order in which actions were executed. */
  position: number | null;
  client_id: string | null;
}
export interface IncidentRow {
  id: number; title: string; status: string; topic: string | null; vector: [number, number][]; expected: number | null; reply: string;
  resolution: string; detected_at: string; opened_at: string | null; opened_by: string | null; closed_at: string | null; closed_by: string | null;
}
export interface Version {
  article_id: string; version: number; source: string; title: string; text: string; removed: number; by: string; at: string | null; note: string;
}
export interface PromiseRow {
  id: number; ticket_id: number; message_id: number; by: string; text: string; made_at: string; due_at: string; closed_at: string | null; how: string | null;
}
interface Tables {
  promises: PromiseRow;
  conversations: Conversation; messages: Message; tickets: TicketRow; staff: Staff; orders: OrderRow; actions: ActionRow;
  verifications: { id: string; conversation_id: string; order_id: string; email: string | null; asked: string; code_hash: string; attempts: number; used: boolean; created_at: string };
  incidents: IncidentRow; incident_chats: { conversation_id: string; incident_id: number; at: string; told: number };
  article_versions: Version; article_cases: { question: string; article_id: string }; dismissed_gaps: { question: string; by: string; at: string };
  audit: { id: number; at: string; actor: string; action: string; subject: string; detail: string };
  outbox: { id: number; to_email: string; subject: string; created_at: string };
  settings: Limits;
  sessions: { staff_id: number; expires_at: string };
}
type Name = keyof Tables;
export type Changes = Record<string, [string | number, Row | null][]>;

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
/** Someone else changed the row since the caller last read it. */
export const conflict = (message: string) => new HttpError(409, message);
/** The request is understood but not allowed. */
export const refused = (message: string) => new HttpError(422, message);
export const missing = (message: string) => new HttpError(404, message);

/** What the server takes from its machine. Tests replace it with a fixed clock and counted ids. */
export interface Machine {
  now(): number;
  hex(bytes: number): string;
  secret(bytes: number): string;
  below(n: number): number;
  ms(): number;
}

const URGENCY: Record<Priority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };
const PROGRESS = { open: 0, in_progress: 1, resolved: 2 };
export const desc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
export const asc = (a: string, b: string) => -desc(a, b);

export class Store {
  private tables = new Map<Name, Map<string | number, Row>>();
  private written = new Map<Name, Set<string | number>>();
  private undo: [Name, string | number, Row | undefined][] | null = null;
  private last: Partial<Record<Name, number>> = {};
  private threads = new Map<string, Message[]>();
  private ticketsOf = new Map<string, number[]>();
  private promised = new Map<number, number[]>();

  /** Grows with every change. */
  writes = 0;

  constructor(readonly machine: Machine) {}

  now = () => this.machine.now();
  stamp = () => iso(this.now());

  private table(name: Name) {
    let table = this.tables.get(name);
    if (!table) this.tables.set(name, (table = new Map()));
    return table;
  }
  get<N extends Name>(name: N, key: string | number): Tables[N] | undefined {
    return this.table(name).get(key) as Tables[N] | undefined;
  }
  all<N extends Name>(name: N): Tables[N][] {
    return [...this.table(name).values()] as unknown as Tables[N][];
  }
  put<N extends Name>(name: N, key: string | number, row: Tables[N]) {
    this.set(name, key, row as unknown as Row);
  }
  patch<N extends Name>(name: N, key: string | number, fields: Partial<Tables[N]>) {
    this.set(name, key, { ...this.table(name).get(key), ...fields } as Row);
  }
  remove(name: Name, key: string | number) {
    this.set(name, key, undefined);
  }
  nextId(name: Name): number {
    return (this.last[name] ?? 0) + 1;
  }

  private set(name: Name, key: string | number, row: Row | undefined) {
    this.writes++;
    const table = this.table(name);
    const before = table.get(key);
    this.undo?.push([name, key, before]);
    let written = this.written.get(name);
    if (!written) this.written.set(name, (written = new Set()));
    written.add(key);
    if (row) table.set(key, row);
    else table.delete(key);
    if (typeof key === "number" && row) this.last[name] = Math.max(this.last[name] ?? 0, key);
    // Indexes. Messages are only ever added, or taken back.
    if (name === "messages") {
      const conv = ((row ?? before) as unknown as Message).conversation_id;
      const thread = (this.threads.get(conv) ?? []).filter((m) => m.id !== key);
      if (row) thread.push(row as unknown as Message);
      this.threads.set(conv, thread);
    }
    if (name === "promises" && !before !== !row) {
      const ticket = ((row ?? before) as unknown as PromiseRow).ticket_id;
      const ids = (this.promised.get(ticket) ?? []).filter((id) => id !== key);
      this.promised.set(ticket, row ? [...ids, key as number] : ids);
    }
    if (name === "tickets" && !before !== !row) {
      const conv = ((row ?? before) as unknown as TicketRow).conversation_id;
      const ids = (this.ticketsOf.get(conv) ?? []).filter((id) => id !== key);
      this.ticketsOf.set(conv, row ? [...ids, key as number] : ids);
    }
  }

  /** One atomic unit of work. Nested calls join the outer one. */
  tx<T>(work: () => T): T {
    if (this.undo) return work();
    const last = { ...this.last };
    this.undo = [];
    try {
      return work();
    } catch (error) {
      const steps = this.undo;
      this.undo = null;
      for (const [name, key, row] of steps.reverse()) this.set(name, key, row);
      this.last = last;
      throw error;
    } finally {
      this.undo = null;
    }
  }

  /** Every row written since `seal`, for saving. */
  changes(): Changes {
    return Object.fromEntries([...this.written].map(([name, keys]) => [name, [...keys].map((k) => [k, this.table(name).get(k) ?? null] as [string | number, Row | null])]));
  }
  apply(changes: Changes) {
    for (const [name, rows] of Object.entries(changes)) for (const [key, row] of rows) this.set(name as Name, key, row ?? undefined);
  }
  /** Marks everything so far as the starting data. */
  seal() {
    this.written.clear();
  }

  // Conversations ------------------------------------------------------------------

  createConversation(name: string, email: string | null, at = this.now(), token: string | null = null): Conversation {
    const id = this.machine.hex(8);
    const conv: Conversation = {
      id, customer_name: name, customer_email: email, status: "bot_active", intent: null, csat: null, created_at: iso(at), updated_at: iso(at),
      token_hash: token && digest(token), verified_email: null, verified_until: null,
    };
    this.put("conversations", id, conv);
    return conv;
  }
  /** The conversation, only if `token` is the secret handed out when it was created. */
  customerConversation(id: string, token: string | null): Conversation | undefined {
    const conv = this.get("conversations", id);
    return conv?.token_hash && conv.token_hash === digest(token ?? "") ? conv : undefined;
  }
  updateConversation(id: string, fields: Partial<Conversation>, at = this.now()) {
    this.patch("conversations", id, { ...fields, updated_at: iso(at) });
  }
  listConversations(status: string | null, limit: number, search: string | null) {
    const like = search && fold(search);
    return this.all("conversations")
      .filter((c) => (!status || c.status === status) && (!like || fold(c.customer_name).includes(like) || fold(c.customer_email ?? "").includes(like)
        || this.thread(c.id).some((m) => fold(m.content).includes(like))))
      .sort((a, b) => desc(a.updated_at, b.updated_at))
      .slice(0, limit)
      .map(({ token_hash: _, verified_email: _e, verified_until: _u, ...c }) => {
        const thread = this.thread(c.id);
        return { ...c, message_count: thread.length, last_message: thread.at(-1)?.content ?? null, ticket_id: this.ticketsOf.get(c.id)?.at(-1) ?? null };
      });
  }

  // Messages -------------------------------------------------------------------------

  thread = (conv: string): readonly Message[] => this.threads.get(conv) ?? [];
  addMessage(conv: string, role: Message["role"], content: string, extra: Partial<Message> = {}, at = this.now()): Message {
    return this.tx(() => {
      const id = this.nextId("messages");
      const message: Message = {
        intent: null, confidence: null, response_ms: null, sources: [], author: null, client_id: null, meta: null,
        ...extra, id, conversation_id: conv, role, content, created_at: iso(at),
      };
      this.put("messages", id, message);
      this.updateConversation(conv, {}, at);
      return message;
    });
  }
  /** Messages in order. Internal notes are left out unless asked for. */
  messages = (conv: string, after = 0, internal = false) => this.thread(conv).filter((m) => m.id > after && (internal || m.role !== "note"));
  messageByClientId = (conv: string, id: string) => this.thread(conv).find((m) => m.client_id === id);
  /** The recent chat whose first message carried this id. */
  openedWith(id: string, since: number): string | undefined {
    const m = this.all("messages").find((m) => m.client_id === id && m.created_at >= iso(since));
    return m && this.thread(m.conversation_id).find((x) => x.role === "user") === m ? m.conversation_id : undefined;
  }
  firstQuestion = (conv: string) => this.thread(conv).find((m) => m.role === "user")?.content ?? null;

  // Tickets ----------------------------------------------------------------------------

  createTicket(conv: string, fields: Pick<TicketRow, "reason" | "summary" | "priority" | "category">, at = this.now()): Ticket {
    const id = this.nextId("tickets");
    this.put("tickets", id, {
      id, conversation_id: conv, status: "open", ...fields, assignee: null, created_at: iso(at), first_agent_reply_at: null,
      resolved_at: null, assignee_id: null, routing: null, version: 1,
    });
    return this.ticket(id)!;
  }
  ticket(id: number): Ticket | undefined {
    const row = this.get("tickets", id);
    if (!row) return undefined;
    const conv = this.get("conversations", row.conversation_id)!;
    const thread = this.thread(conv.id);
    const mine = thread.filter((m) => m.role === "user");
    const answered = thread.reduce((at, m) => (m.role === "agent" ? m.id : at), 0);
    return {
      ...row, customer_name: conv.customer_name, customer_email: conv.customer_email, verified_email: conv.verified_email,
      last_message_id: thread.reduce<number | null>((at, m) => (m.role === "note" ? at : m.id), null),
      last_customer_message: mine.at(-1)?.content ?? null,
      waiting_since: mine.filter((m) => m.id > answered).map((m) => m.created_at).sort()[0] ?? null,
      promise_due: this.openPromise(id)?.due_at ?? null,
    };
  }
  promisesOf = (ticket: number) => (this.promised.get(ticket) ?? []).map((id) => this.get("promises", id)!);
  openPromise = (ticket: number) => this.promisesOf(ticket).find((p) => !p.closed_at);
  ticketsFor = (conv: string) => (this.ticketsOf.get(conv) ?? []).map((id) => this.get("tickets", id)!);
  openTicketFor(conv: string): Ticket | undefined {
    const row = this.ticketsFor(conv).filter((t) => t.status !== "resolved").at(-1);
    return row && this.ticket(row.id);
  }
  listTickets(status: string | null = null, conv: string | null = null): Ticket[] {
    return (conv ? this.ticketsFor(conv) : this.all("tickets"))
      .filter((t) => (status === "active" ? t.status !== "resolved" : !status || t.status === status))
      .sort((a, b) => PROGRESS[a.status] - PROGRESS[b.status] || URGENCY[a.priority] - URGENCY[b.priority] || desc(a.created_at, b.created_at))
      .slice(0, 500)
      .map((t) => this.ticket(t.id)!);
  }
  /** Every write bumps `version`. Pass the one you read to refuse a lost update. */
  updateTicket(id: number, fields: Partial<TicketRow>, expected: number | null = null) {
    const row = this.get("tickets", id);
    if (!row || (expected !== null && row.version !== expected)) {
      if (expected !== null) throw conflict("Ticket was changed by someone else");
      return;
    }
    this.patch("tickets", id, { ...fields, version: row.version + 1 });
  }
  dueAt = (t: Ticket) => state(t, this.now()).due_at;

  log(actor: string, action: string, subject: string, detail = "") {
    const id = this.nextId("audit");
    this.put("audit", id, { id, at: this.stamp(), actor, action, subject, detail });
  }
  mail(to: string, subject: string) {
    const id = this.nextId("outbox");
    this.put("outbox", id, { id, to_email: to, subject, created_at: this.stamp() });
  }
}

/** SQLite's LIKE ignores case for a to z only. */
const fold = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
