import { CalendarClock, CircleCheck, Keyboard, MessagesSquare, PanelRight, TriangleAlert, UserPlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type Conversation, type Ticket } from "../api";
import { ago, dueLabel, firstName, topic } from "../format";
import { useSession } from "../session";
import { Avatar, Dialog, Empty, Failed, Loading, MenuItem, Popover, SearchField, Tabs, usePolling, useToast } from "../ui";
import Details from "./Details";
import Thread, { type ThreadHandle } from "./Thread";

type View = "mine" | "queue" | "all" | "done" | "bot";

const KEYS: [string, string][] = [
  ["J / K", "Next or previous"],
  ["R", "Reply"],
  ["N", "Internal note"],
  ["D", "Draft an answer"],
  ["A", "Assign to me"],
  ["E", "Resolve"],
  ["X", "Select"],
  ["/", "Search"],
  ["?", "This list"],
];

export default function Inbox() {
  const { ticketId, conversationId } = useParams();
  const navigate = useNavigate();
  const { staff } = useSession();
  const toast = useToast();
  const [view, setView] = useState<View>(conversationId ? "bot" : "all");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [showKeys, setShowKeys] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const thread = useRef<ThreadHandle>(null);

  const { data: tickets, error, refresh } = usePolling(() => api.tickets(), 4000);
  const { data: incidents } = usePolling(api.incidents, 15000);
  const suggested = incidents?.find((i) => i.status === "suggested");
  const search = query.trim();
  const { data: chats } = usePolling(
    async () => (view === "bot" || search.length > 1 ? api.conversations(search, view === "bot" && !search ? "bot_active" : "") : null),
    8000,
    [view, search],
  );

  const open = useMemo(() => tickets?.filter((t) => t.status !== "resolved") ?? [], [tickets]);
  const groups = useMemo(
    () => ({
      mine: open.filter((t) => t.assignee_id === staff.id),
      queue: open.filter((t) => !t.assignee_id),
      all: open,
      done: tickets?.filter((t) => t.status === "resolved").slice(0, 60) ?? [],
      bot: [] as Ticket[],
    }),
    [open, tickets, staff.id],
  );
  const searching = search.length > 1;
  const rows = searching ? [] : groups[view];

  const wanted = ticketId ? Number(ticketId) : null;
  const current = conversationId
    ? (tickets?.find((t) => t.conversation_id === conversationId && t.status !== "resolved") ?? null)
    : (tickets?.find((t) => t.id === wanted) ?? (wanted ? null : (groups.all[0] ?? null)));
  const openConversation = conversationId ?? current?.conversation_id ?? null;
  // A chat that has a ticket is in the open list, not with the bot.
  const ticketed = Boolean(conversationId && current);
  useEffect(() => {
    if (ticketed) setView("all");
  }, [ticketed]);
  // On a phone the list is its own screen until something is chosen.
  const chosen = Boolean(ticketId || conversationId);

  const select = useCallback((t: Ticket) => navigate(`/dashboard/inbox/${t.id}`), [navigate]);

  const resolve = useCallback(
    async (t: Ticket) => {
      try {
        const done = await api.updateTicket(t.id, { status: "resolved", version: t.version });
        const at = rows.findIndex((r) => r.id === t.id);
        const next = rows[at + 1] ?? rows[at - 1];
        if (next) select(next);
        refresh();
        toast(`#${t.id} resolved`, {
          undo: async () => {
            try {
              await api.updateTicket(done.id, { status: "in_progress" });
              select(done);
            } catch (e) {
              toast((e as Error).message, { bad: true });
            }
            refresh();
          },
        });
      } catch (e) {
        toast((e as Error).message, { bad: true });
        refresh();
      }
    },
    [rows, refresh, select, toast],
  );

  const pick = (id: number) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function bulk(body: { status?: "resolved"; staff_id?: number }, done: string) {
    try {
      const { changed } = await api.bulk({ ids: [...picked], ...body });
      toast(`${changed} ${done}`);
      setPicked(new Set());
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    refresh();
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement;
      if (el.closest("dialog") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
        if (e.key === "Escape") el.blur();
        return;
      }
      const at = rows.findIndex((r) => r.id === current?.id);
      const run: Record<string, () => void> = {
        j: () => rows[at + 1] && select(rows[at + 1]),
        k: () => rows[at - 1] && select(rows[at - 1]),
        r: () => thread.current?.focus("reply"),
        n: () => thread.current?.focus("note"),
        d: () => thread.current?.draft(),
        a: () => current && api.assign(current.id, staff.id, current.version).then(refresh, refresh),
        e: () => current && current.status !== "resolved" && resolve(current),
        x: () => current && pick(current.id),
        "/": () => searchRef.current?.focus(),
        "?": () => setShowKeys(true),
      };
      const action = run[e.key];
      if (action) {
        e.preventDefault();
        action();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [rows, current, select, resolve, refresh, staff.id]);

  return (
    <div className="flex h-full min-h-0 gap-4 px-2 py-3 md:px-4 lg:px-8 lg:pb-6">
      <h1 className="sr-only">Inbox</h1>
      <section
        aria-label="Conversations"
        className={`card w-full shrink-0 flex-col md:flex md:w-[340px] xl:w-[356px] ${chosen ? "hidden" : "flex"}`}
      >
        <div className="space-y-3 p-3">
          <SearchField inputRef={searchRef} label="Search all chats" value={query} onChange={setQuery} />
          {!searching && (
            <Tabs
              label="Views"
              value={view}
              onChange={(v) => {
                setView(v);
                setPicked(new Set());
              }}
              items={[
                { id: "all", label: "Open", count: groups.all.length },
                { id: "mine", label: "Mine", count: groups.mine.length },
                { id: "queue", label: "Queue", count: groups.queue.length },
                { id: "bot", label: "Bot" },
                { id: "done", label: "Done" },
              ]}
            />
          )}
        </div>

        {suggested && !searching && (
          <Link to="/dashboard/incidents" className="mx-3 mb-3 flex items-center gap-3 rounded-2xl bg-warn-soft px-3 py-2.5 text-warn transition hover:brightness-97">
            <TriangleAlert size={18} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block font-semibold">{suggested.chats.length} chats, one problem</span>
              <span className="block truncate text-xs">{suggested.title}</span>
            </span>
          </Link>
        )}
        {picked.size > 0 && (
          <div className="mx-3 mb-3 flex items-center gap-2 rounded-2xl bg-soft p-1.5 pl-3">
            <span className="mr-auto font-medium">{picked.size} selected</span>
            <AssignMenu label="Assign" onPick={(id) => id && bulk({ staff_id: id }, "assigned")} />
            <button className="btn btn-sm" onClick={() => bulk({ status: "resolved" }, "resolved")}>Resolve</button>
          </div>
        )}

        <div className="relative min-h-0 flex-1 overflow-y-auto border-t border-line p-2">
          {error && !tickets ? (
            <Failed error={error} retry={refresh} />
          ) : !tickets ? (
            <Loading />
          ) : searching || view === "bot" ? (
            <ChatRows chats={chats} active={openConversation} onOpen={(c) => navigate(`/dashboard/conversations/${c.id}`)} />
          ) : rows.length === 0 ? (
            <Empty icon={CircleCheck}>{view === "queue" ? "Nobody is waiting" : "Nothing here"}</Empty>
          ) : (
            <ul className="space-y-1">
              {rows.map((t) => (
                <TicketRow
                  key={t.id}
                  ticket={t}
                  active={t.id === current?.id}
                  picked={picked.has(t.id)}
                  me={staff.id}
                  onOpen={() => select(t)}
                  onPick={() => pick(t.id)}
                />
              ))}
            </ul>
          )}
        </div>
        <button className="hidden items-center gap-2 border-t border-line px-4 py-2.5 text-left text-xs text-muted hover:text-ink md:flex" onClick={() => setShowKeys(true)}>
          <Keyboard size={16} aria-hidden="true" /> <span className="mr-auto">Keyboard shortcuts</span> <kbd>?</kbd>
        </button>
      </section>

      <section aria-label="Conversation" className={`card min-w-0 flex-1 flex-col md:flex ${chosen ? "flex" : "hidden"}`}>
        {openConversation ? (
          <Thread
            key={openConversation}
            ref={thread}
            conversationId={openConversation}
            ticket={current}
            onChanged={refresh}
            onResolve={resolve}
            onBack={() => navigate("/dashboard/inbox")}
            detailsButton={
              current && (
                <button className="btn btn-sm btn-icon xl:hidden" aria-label="Customer details" title="Customer details" onClick={() => setShowDetails(true)}>
                  <PanelRight size={16} />
                </button>
              )
            }
          />
        ) : tickets ? (
          <Empty icon={MessagesSquare}>{wanted ? "This ticket does not exist" : "All caught up"}</Empty>
        ) : null}
      </section>

      {current && (
        <aside aria-label="Customer" className="-my-3 -mr-2 hidden w-[348px] shrink-0 overflow-y-auto py-3 pr-2 xl:block">
          <Details key={current.id} ticket={current} onChanged={refresh} />
        </aside>
      )}
      {current && showDetails && (
        <Dialog title="Customer" onClose={() => setShowDetails(false)}>
          <Details ticket={current} onChanged={refresh} />
        </Dialog>
      )}
      {showKeys && (
        <Dialog title="Keyboard shortcuts" onClose={() => setShowKeys(false)}>
          <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2.5">
            {KEYS.map(([key, what]) => (
              <div key={key} className="contents">
                <dt><kbd>{key}</kbd></dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
        </Dialog>
      )}
    </div>
  );
}

function TicketRow({ ticket: t, active, picked, me, onOpen, onPick }: {
  ticket: Ticket;
  active: boolean;
  picked: boolean;
  me: number;
  onOpen: () => void;
  onPick: () => void;
}) {
  const due = dueLabel(t.sla);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const other = t.viewers.find((v) => v.staff_id !== me);
  return (
    <li ref={ref} className={`group relative rounded-2xl transition-colors ${active ? "bg-soft max-md:bg-transparent" : "hover:bg-ink/4"}`}>
      <input
        type="checkbox"
        checked={picked}
        onChange={onPick}
        aria-label={`Select ticket ${t.id}`}
        className={`absolute top-5.5 left-5 z-10 ${picked ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
      />
      <button onClick={onOpen} aria-current={active || undefined} className="flex w-full gap-3 rounded-2xl px-2.5 py-3 text-left">
        <span className={picked ? "opacity-0" : "group-hover:opacity-0"}><Avatar name={t.customer_name} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="mr-auto truncate font-semibold">{t.customer_name}</span>
            {(t.priority === "urgent" || t.priority === "high") && t.status !== "resolved" && (
              <span className={`h-2 w-2 shrink-0 rounded-full ${t.priority === "urgent" ? "bg-bad" : "bg-[#e0912b]"}`} title={t.priority === "urgent" ? "Urgent" : "High priority"}><span className="sr-only">{t.priority}</span></span>
            )}
            {t.status === "resolved" ? <span className="text-xs text-muted tabular-nums">{ago(t.resolved_at!)}</span> : (
              <span className={`badge tabular-nums ${{ late: "badge-bad", soon: "badge-warn", calm: "" }[due.tone]}`} title={t.sla.phase === "promise" ? `Promised ${t.promise!.label}` : t.sla.paused ? "The clock is stopped outside opening hours" : undefined}>{t.sla.phase === "promise" && <CalendarClock size={13} role="img" aria-label="Promise" />}{due.text}</span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-muted">{t.last_customer_message}</span>
          <span className="mt-1 flex justify-between gap-2 text-xs text-muted">
            <span className={`truncate ${t.approvals ? "font-medium text-warn" : ""}`}>{t.approvals ? "Needs approval" : t.incident ? t.incident.title : topic(t.category)}</span>
            <span className="shrink-0">
              {other ? <span className="font-medium text-warn">{firstName(other.name)} {other.typing ? "is typing" : "is here"}</span> : t.assignee ? firstName(t.assignee) : "Unassigned"}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

const STATUS = { bot_active: "With Fern", resolved: "Solved by Fern", escalated: "With the team", closed: "Closed" };

function ChatRows({ chats, active, onOpen }: { chats: Conversation[] | null; active: string | null; onOpen: (c: Conversation) => void }) {
  if (!chats) return <Loading />;
  if (!chats.length) return <Empty>No chats found</Empty>;
  return (
    <ul className="space-y-1">
      {chats.map((c) => (
        <li key={c.id} className={`rounded-2xl transition-colors ${c.id === active ? "bg-soft" : "hover:bg-ink/4"}`}>
          <button onClick={() => onOpen(c)} aria-current={c.id === active || undefined} className="flex w-full gap-3 rounded-2xl px-2.5 py-3 text-left">
            <Avatar name={c.customer_name} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate font-semibold">{c.customer_name}</span>
                <span className="text-xs text-muted tabular-nums">{ago(c.updated_at)}</span>
              </span>
              <span className="mt-0.5 block truncate text-muted">{c.last_message?.replace(/\*\*/g, "")}</span>
              <span className="mt-1 flex justify-between gap-2 text-xs text-muted">
                <span>{topic(c.intent)}</span>
                <span>{STATUS[c.status]}</span>
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Everyone who can take a ticket, with how busy they are. */
export function AssignMenu({ label, current, onPick }: { label: string; current?: number | null; onPick: (id: number | null) => void }) {
  return (
    <Popover className="btn btn-sm" button={<><UserPlus size={16} className="text-muted" aria-hidden="true" /> {label}</>} label={current === undefined ? undefined : `Assigned to ${label}`}>
      {(close) => <People current={current} onPick={(id) => (onPick(id), close())} />}
    </Popover>
  );
}

function People({ current, onPick }: { current?: number | null; onPick: (id: number | null) => void }) {
  const { data: team } = usePolling(api.team, 15000);
  if (!team) return <Loading />;
  return (
    <>
      {team.map((p) => (
        <MenuItem key={p.id} checked={p.id === current} onClick={() => onPick(p.id)}>
          <span className="flex items-center gap-2.5"><Avatar name={p.name} look="agent" size="sm" /> {p.name}</span>
          <span className="text-xs font-normal tabular-nums text-muted">{p.status === "away" ? "Away" : `${p.load} of ${p.capacity}`}</span>
        </MenuItem>
      ))}
      {current != null && <MenuItem onClick={() => onPick(null)}>Back to the queue</MenuItem>}
    </>
  );
}
