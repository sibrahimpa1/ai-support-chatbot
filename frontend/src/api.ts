import { send } from "./runtime";

export type Role = "user" | "assistant" | "agent" | "system" | "note";
export type Priority = "low" | "normal" | "high" | "urgent";
export type ActionKind = "cancel_order" | "change_address" | "refund";
export type RefundReason = "damaged" | "missing" | "duplicate_charge" | "goodwill";

export interface Offer {
  kind: ActionKind | "track" | "verify";
  reason: RefundReason | null;
}

export interface Message {
  id: number;
  role: Role;
  content: string;
  intent?: string | null;
  confidence?: number | null;
  sources: string[];
  created_at: string;
  author: string | null;
  meta: { offer?: Offer; action_id?: string; incident_id?: number } | null;
}

export interface Sla {
  phase: "first_reply" | "next_reply" | "promise" | "resolve" | "done";
  due_at: string;
  minutes_left: number | null;
  breached: boolean;
  paused: boolean;
}

/** Something the team told a customer it would do by a certain time. */
export interface Promised {
  id: number;
  by: string;
  text: string;
  due_at: string;
  label: string;
  late: boolean;
}

export interface Viewer {
  ticket_id: number;
  staff_id: number;
  name: string;
  typing: boolean;
}

export interface Ticket {
  id: number;
  conversation_id: string;
  status: "open" | "in_progress" | "resolved";
  priority: Priority;
  category: string | null;
  reason: string;
  assignee: string | null;
  assignee_id: number | null;
  created_at: string;
  resolved_at: string | null;
  customer_name: string;
  customer_email: string | null;
  verified_email: string | null;
  last_message_id: number;
  last_customer_message: string | null;
  version: number;
  routing: { by: string; considered: { staff_id: number; name: string; fits: boolean; why: string }[] } | null;
  sla: Sla;
  promise: Promised | null;
  viewers: Viewer[];
  /** Requests on this chat that wait for a decision. */
  approvals: number;
  incident?: { id: number; title: string; status: Incident["status"] } | null;
}

export type ConversationStatus = "bot_active" | "resolved" | "escalated" | "closed";

export interface Conversation {
  id: string;
  customer_name: string;
  customer_email: string | null;
  status: ConversationStatus;
  intent: string | null;
  csat: number | null;
  created_at: string;
  updated_at: string;
  last_message?: string;
  ticket_id?: number | null;
}

export interface ConversationDetail extends Conversation {
  messages: Message[];
  tickets: Ticket[];
}

export interface Address {
  line1: string;
  city: string;
  region: string;
  postcode: string;
}

export interface OrderOption {
  kind: ActionKind;
  reason: RefundReason | null;
  allowed: boolean;
  why_not: string | null;
}

export interface Order {
  id: string;
  customer: string;
  status: string;
  eta: string | null;
  carrier: string | null;
  tracking: string | null;
  items: { name: string; price: number }[];
  address: Address;
  address_line: string;
  total: number;
  paid: number;
  payments: number[];
  refunded: number;
  placed_at: string;
  mine?: boolean;
  options: OrderOption[];
}

export interface Rule {
  label: string;
  ok: boolean;
  detail: string;
  blocks: boolean;
}

export interface Decision {
  outcome: "auto" | "approval" | "denied";
  amount: number;
  approver: "agent" | "lead" | null;
  rules: Rule[];
}

export interface OrderAction {
  id: string;
  order_id: string;
  kind: ActionKind;
  title: string;
  amount: number;
  state: "quoted" | "pending" | "executed" | "declined" | "reversed";
  params: { reason?: RefundReason; items?: number[] };
  address_line?: string;
  needs_approval: boolean;
  note: string | null;
  created_at: string;
  decision?: Decision;
  requested_by?: string;
  requested_by_id?: number | null;
  decided_by?: string | null;
  reversible?: boolean;
}

export interface ActionRequest {
  order_id: string;
  kind: ActionKind;
  reason?: RefundReason;
  items?: number[];
  address?: Address;
  amount?: number;
  client_id?: string;
}

export interface TicketContext {
  verified: boolean;
  orders: Order[];
  actions: OrderAction[];
  earlier: Pick<Conversation, "id" | "intent" | "status" | "created_at">[];
}

export interface Person {
  id: number;
  name: string;
  email: string;
  role: "agent" | "lead";
  skills: string[];
  capacity: number;
  status: "available" | "away";
  load: number;
}

export interface Summary {
  chats: number;
  solved_by_bot: number | null;
  first_reply: number | null;
  on_time: number | null;
  helpful: number | null;
  ratings: number;
}

export interface Report {
  days: number;
  now: Summary;
  before: Summary;
  daily: { date: string; bot: number; team: number }[];
  topics: (Summary & { topic: string })[];
  team: { name: string; tickets: number; first_reply: number | null; on_time: number | null }[];
  promises: Record<"now" | "before", { due: number; kept: number | null }>;
  refunds: { n: number; total: number; automatic: number };
}

export interface ModelQuality {
  n_cases: number;
  intents: Record<string, { accuracy: number; macro_f1: number }>;
  retrieval: Record<string, { recall_at_1: number; recall_at_3: number; mrr: number }>;
  escalation: Record<
    string,
    { escalation_precision: number; escalation_recall: number; escalation_f1: number; self_service_rate: number }
  >;
  intent_errors: [string, string, string][];
}

export interface Limits {
  auto_refund: number;
  auto_refund_30d: number;
  agent_refund: number;
  change_window_minutes: number;
  claim_days: number;
  claim_days_rewards: number;
}

export interface AuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  subject: string;
  detail: string;
}

export interface Health {
  company: string;
  provider: string;
  model: string | null;
  knowledge_base_chunks: number;
  nlu: string;
  retrieval: string;
}

export interface Article {
  id: string;
  source: string;
  title: string;
  text: string;
  version: number;
  updated_at: string | null;
  updated_by: string | null;
}

export interface ArticleVersion {
  version: number;
  source: string;
  title: string;
  text: string;
  removed: number;
  by: string;
  at: string | null;
  note: string;
}

export interface ArticleBody {
  id: string | null;
  source: string;
  title: string;
  text: string;
  questions: string[];
  version: number | null;
  reason?: string;
}

export interface Check {
  known: number;
  passed: number;
  broken: { question: string; before: string; after: string | null }[];
  targets: { question: string; answered: boolean; article: string | null }[];
}

export interface Gap {
  key: string;
  question: string;
  topic: string;
  chats: number;
  unsolved: number;
  handed: number;
  unhappy: number;
  last_at: string;
  article: { id: string; title: string } | null;
  questions: string[];
  conversations: string[];
}

export type GapDraft = Gap & {
  draft: { id: string | null; source: string; title: string; text: string; version: number | null; author: string | null; replies: number };
};

export interface Incident {
  id: number;
  title: string;
  status: "suggested" | "active" | "resolved";
  topic: string | null;
  expected: number | null;
  reply: string;
  resolution: string;
  detected_at: string;
  opened_at: string | null;
  opened_by: string | null;
  closed_at: string | null;
  closed_by: string | null;
  open_tickets: number;
  chats: { id: string; customer_name: string; at: string; told: number; ticket_id: number | null; ticket_status: string | null; message: string }[];
}

export interface Session {
  staff: Omit<Person, "load"> | null;
  demo: boolean;
  demo_staff: { id: number; name: string; role: "agent" | "lead" }[];
}

/** The widget's proof that a conversation belongs to this browser. */
export interface Chat {
  id: string;
  token: string;
}

// Same-origin by default (Vite proxy in dev, FastAPI serves the build in prod).
const BASE = import.meta.env.VITE_API_URL ?? "";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, method = "GET", body?: unknown, chat?: Chat | null): Promise<T> {
  const res = await send(`${BASE}${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(chat ? { "X-Conversation-Token": chat.token } : {}),
    },
    // Leaving a ticket is reported even while the page is closing.
    keepalive: method === "DELETE",
  }).catch(() => {
    throw new ApiError(0, "The support server is not responding");
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.detail;
    throw new ApiError(res.status, typeof detail === "string" ? detail : "Check the form and try again");
  }
  return res.json() as Promise<T>;
}

const get = <T>(path: string) => request<T>(path);
const post = <T>(path: string, body: unknown = {}) => request<T>(path, "POST", body);
const own = (c: Chat, path: string) => `/api/conversations/${c.id}/${path}`;

/** crypto.randomUUID only exists on https and localhost; this works everywhere. */
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(16).padStart(8, "0")).join("");

/** A request that failed is sent again under the same id, so it can never arrive twice.
 *  Changed content is a new request. */
export const attemptFor = (last: { content: string; id: string }, content: string) =>
  last.content === content ? last : { content, id: uid() };

export interface ChatReply {
  conversation_id: string;
  token: string | null;
  escalated: boolean;
  ticket_id: number | null;
  user_message: Message;
  reply: Message | null;
}

/** Calls made by the customer's widget. */
export const chatApi = {
  send: (message: string, chat: Chat | null, client_id: string) =>
    request<ChatReply>("/api/chat", "POST", { message, conversation_id: chat?.id, customer_name: "Website visitor", client_id }, chat),
  messages: (c: Chat, after = 0) =>
    request<{ status: ConversationStatus; ticket_id: number | null; agent: string | null; verified: boolean; promise: string | null; messages: Message[] }>(
      own(c, `messages?after=${after}`), "GET", undefined, c,
    ),
  escalate: (c: Chat) => request<{ ticket_id: number }>(own(c, "escalate"), "POST", {}, c),
  feedback: (c: Chat, helpful: boolean) => request<{ ok: boolean }>(own(c, "feedback"), "POST", { helpful }, c),
  verify: (c: Chat, order_id: string, email: string) =>
    request<{ verification_id: string; sent_to: string; expires_minutes: number; demo_code?: string | null }>(
      own(c, "verify"), "POST", { order_id, email }, c,
    ),
  verifyConfirm: (c: Chat, verification_id: string, code: string) =>
    request<{ verified: boolean }>(own(c, "verify/confirm"), "POST", { verification_id, code }, c),
  orders: (c: Chat) => request<Order[]>(own(c, "orders"), "GET", undefined, c),
  quote: (c: Chat, body: ActionRequest) => request<OrderAction>(own(c, "actions"), "POST", body, c),
  confirm: (c: Chat, id: string) => request<OrderAction>(own(c, `actions/${id}/confirm`), "POST", {}, c),
};

/** Calls made by signed-in staff. */
export const api = {
  health: () => get<Health>("/api/health"),
  session: () => get<Session>("/api/auth/me"),
  signIn: (email: string, password: string) => post("/api/auth/sign-in", { email, password }),
  signOut: () => post("/api/auth/sign-out"),
  demoSignIn: (staff_id: number) => post("/api/auth/demo", { staff_id }),

  tickets: (status = "") => get<Ticket[]>(`/api/tickets${status && `?status=${status}`}`),
  conversations: (q = "", status = "") =>
    get<Conversation[]>(`/api/conversations?${new URLSearchParams({ limit: "100", ...(q && { q }), ...(status && { status }) })}`),
  conversation: (id: string) => get<ConversationDetail>(`/api/conversations/${id}`),
  takeOver: (conversationId: string) => post<Ticket>(`/api/conversations/${conversationId}/take-over`),
  updateTicket: (id: number, body: { status?: Ticket["status"]; priority?: Priority; version?: number }) =>
    request<Ticket>(`/api/tickets/${id}`, "PATCH", body),
  bulk: (body: { ids: number[]; status?: "resolved"; priority?: Priority; staff_id?: number }) =>
    post<{ changed: number }>("/api/tickets/bulk", body),
  assign: (id: number, staff_id: number | null, version?: number) =>
    post<Ticket>(`/api/tickets/${id}/assign`, { staff_id, version }),
  reply: (id: number, content: string, last_message_id: number | undefined, client_id: string, promise: { track: boolean; keeps?: boolean }) =>
    post<Message>(`/api/tickets/${id}/reply`, { content, last_message_id, client_id, ...promise }),
  readPromise: (id: number, content: string) =>
    post<{ promise: { text: string; label: string; closed: boolean } | null; keeps: boolean }>(`/api/tickets/${id}/promise`, { content }),
  promiseDone: (id: number) => post(`/api/promises/${id}/done`),
  promiseReopen: (id: number) => post(`/api/promises/${id}/reopen`),
  note: (id: number, content: string) => post<Message>(`/api/tickets/${id}/notes`, { content }),
  draft: (id: number) =>
    post<{ content: string; confidence: number; sources: string[] }>(`/api/tickets/${id}/draft`),
  presence: (id: number, typing: boolean) => post<Viewer[]>(`/api/tickets/${id}/presence`, { typing }),
  leave: (id: number) => request(`/api/tickets/${id}/presence`, "DELETE"),
  context: (id: number) => get<TicketContext>(`/api/tickets/${id}/context`),
  askToVerify: (id: number) => post(`/api/tickets/${id}/request-verification`),
  preview: (id: number, body: ActionRequest) => post<Decision>(`/api/tickets/${id}/actions?dry_run=true`, body),
  act: (id: number, body: ActionRequest) => post<OrderAction>(`/api/tickets/${id}/actions`, body),
  decide: (id: string, approve: boolean, note = "") => post<OrderAction>(`/api/actions/${id}/decision`, { approve, note }),
  reverse: (id: string) => post<OrderAction>(`/api/actions/${id}/reverse`),

  team: () => get<Person[]>("/api/team"),
  setAvailability: (status: Person["status"]) => post<{ returned: number }>("/api/me/availability", { status }),
  updatePerson: (id: number, body: { skills?: string[]; capacity?: number }) => request(`/api/team/${id}`, "PATCH", body),
  limits: () => get<Limits>("/api/settings/limits"),
  setLimits: (body: Limits) => request<Limits>("/api/settings/limits", "PUT", body),
  audit: (before?: number) => get<AuditEntry[]>(`/api/audit${before ? `?before=${before}` : ""}`),

  report: (days: number) => get<Report>(`/api/report?days=${days}`),
  modelQuality: () => get<ModelQuality>("/api/model-quality"),
  knowledgeBase: (q?: string) => get<Article[]>(`/api/knowledge-base${q ? `?q=${encodeURIComponent(q)}` : ""}`),

  sections: () => get<string[]>("/api/knowledge-base/sections"),
  checkArticle: (body: ArticleBody) => post<Check>("/api/articles/check", body),
  publishArticle: (body: ArticleBody) => post<{ id: string; version: number; check: Check }>("/api/articles", body),
  articleHistory: (id: string) => get<ArticleVersion[]>(`/api/articles/${encodeURIComponent(id)}/history`),
  restoreArticle: (id: string, version: number, reason = "") => post(`/api/articles/${encodeURIComponent(id)}/restore`, { version, reason }),
  removeArticle: (id: string, reason: string) => post(`/api/articles/${encodeURIComponent(id)}/remove`, { reason }),
  gaps: () => get<Gap[]>("/api/gaps"),
  gap: (key: string) => get<GapDraft>(`/api/gaps/${key}`),
  dismissGap: (question: string, dismissed = true) => post("/api/gaps/dismiss", { question, dismissed }),

  incidents: () => get<Incident[]>("/api/incidents"),
  reportIncident: (title: string, reply: string) => post<Incident>("/api/incidents", { title, reply }),
  openIncident: (id: number, title: string, reply: string) => post<Incident>(`/api/incidents/${id}/open`, { title, reply }),
  editIncident: (id: number, reply: string) => request<Incident>(`/api/incidents/${id}`, "PATCH", { reply }),
  dismissIncident: (id: number) => post(`/api/incidents/${id}/dismiss`),
  resolveIncident: (id: number, message: string, close_tickets: boolean) =>
    post<Incident>(`/api/incidents/${id}/resolve`, { message, close_tickets }),
};
