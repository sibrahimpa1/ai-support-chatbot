import { ArrowLeft, CalendarCheck, CalendarClock, Check, ChevronDown, Lock, RotateCcw, SendHorizontal, Sparkles, X } from "lucide-react";
import { forwardRef, Fragment, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { ApiError, api, attemptFor, type Message, type Priority, type Ticket, type Viewer } from "../api";
import { clock, firstName, percent, sameDay, topic } from "../format";
import { RichText } from "../RichText";
import { useSession } from "../session";
import { Avatar, Failed, Loading, usePolling, useToast } from "../ui";
import { AssignMenu } from "./Inbox";

export interface ThreadHandle {
  focus: (mode: "reply" | "note") => void;
  draft: () => void;
}

interface Props {
  conversationId: string;
  ticket: Ticket | null;
  onChanged: () => void;
  onResolve: (t: Ticket) => void;
  onBack: () => void;
  detailsButton: ReactNode;
}

const PRIORITIES: Priority[] = ["urgent", "high", "normal", "low"];

const Thread = forwardRef<ThreadHandle, Props>(function Thread({ conversationId, ticket, onChanged, onResolve, onBack, detailsButton }, ref) {
  const toast = useToast();
  const { data, error, refresh } = usePolling(() => api.conversation(conversationId), 3000, [conversationId]);
  const [others, setOthers] = useState<Viewer[]>([]);
  const composer = useRef<ThreadHandle>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const typing = useRef(false);
  useImperativeHandle(ref, () => ({
    focus: (mode) => composer.current?.focus(mode),
    draft: () => composer.current?.draft(),
  }));

  const count = data?.messages.length ?? 0;
  // Also when the ticket arrives after the messages: the reply box then takes part of the height.
  const replying = ticket !== null;
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [count, replying]);

  // Tell the others this ticket is open here, and learn who else has it open.
  const id = ticket && ticket.status !== "resolved" ? ticket.id : null;
  useEffect(() => {
    if (!id) return;
    const beat = () => api.presence(id, typing.current).then(setOthers, () => {});
    beat();
    const timer = setInterval(beat, 4000);
    return () => {
      clearInterval(timer);
      api.leave(id).catch(() => {});
    };
  }, [id]);

  async function change(run: () => Promise<unknown>) {
    try {
      await run();
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    onChanged();
    refresh();
  }

  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;

  return (
    <>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <button className="btn btn-quiet btn-icon -mx-2 md:hidden" aria-label="Back to the list" onClick={onBack}>
          <ArrowLeft size={18} />
        </button>
        <Avatar name={data.customer_name} />
        <div className="mr-auto min-w-0 flex-1 basis-28">
          <h2 className="truncate leading-5">{data.customer_name}</h2>
          <p className="truncate text-xs text-muted">{ticket ? `#${ticket.id} · ${ticket.reason.split(/ \(| \//)[0]}` : topic(data.intent)}</p>
        </div>
        {ticket ? (
          <div className="flex items-center gap-2">
            <span className="relative max-sm:hidden">
            <select
              aria-label="Priority"
              className="btn btn-sm appearance-none pr-8"
              value={ticket.priority}
              onChange={(e) => change(() => api.updateTicket(ticket.id, { priority: e.target.value as Priority, version: ticket.version }))}
            >
              {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute top-3 right-2.5 text-muted" aria-hidden="true" />
            </span>
            <AssignMenu
              label={ticket.assignee ? firstName(ticket.assignee) : "Assign"}
              current={ticket.assignee_id}
              onPick={(person) => change(() => api.assign(ticket.id, person, ticket.version))}
            />
            {ticket.status === "resolved" ? (
              <button className="btn btn-sm" onClick={() => change(() => api.updateTicket(ticket.id, { status: "in_progress" }))}><RotateCcw size={16} aria-hidden="true" /> Reopen</button>
            ) : (
              <button className="btn btn-sm" onClick={() => onResolve(ticket)}><Check size={16} className="text-good" aria-hidden="true" /> Resolve</button>
            )}
            {detailsButton}
          </div>
        ) : (
          <button className="btn btn-primary btn-sm" onClick={() => change(() => api.takeOver(conversationId))}>Take over</button>
        )}
      </header>

      {ticket?.promise && <PromiseBar ticket={ticket} onDone={(id) => change(async () => {
        await api.promiseDone(id);
        toast("Promise kept", { undo: () => change(() => api.promiseReopen(id)) });
      })} />}

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto bg-well px-4 py-6 last:rounded-b-[19px]">
        <ol className="mx-auto max-w-2xl space-y-5">
          {data.messages.map((m, i) => (
            <Fragment key={m.id}>
              {i > 0 && !sameDay(data.messages[i - 1].created_at, m.created_at) && (
                <li className="flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">{new Date(m.created_at).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</li>
              )}
              <Bubble message={m} customer={data.customer_name} />
            </Fragment>
          ))}
        </ol>
      </div>

      {ticket && ticket.status !== "resolved" && (
        <Composer
          key={ticket.id}
          ref={composer}
          ticket={ticket}
          others={others}
          lastSeen={data.messages.filter((m) => m.role !== "note").at(-1)?.id}
          onTyping={(on) => {
            if (on === typing.current) return;
            typing.current = on;
            api.presence(ticket.id, on).then(setOthers, () => {});
          }}
          onSent={() => {
            refresh();
            onChanged();
          }}
          onConflict={refresh}
        />
      )}
    </>
  );
});
export default Thread;

function PromiseBar({ ticket: { promise }, onDone }: { ticket: Ticket; onDone: (id: number) => void }) {
  const { id, by, text, label, late } = promise!;
  return (
    <section aria-label="Promise" className={`flex items-center gap-3 border-b border-line px-4 py-2.5 ${late ? "bg-bad-soft" : "bg-soft"}`}>
      <CalendarClock size={18} className={`shrink-0 ${late ? "text-bad" : "text-accent-ink"}`} aria-hidden="true" />
      <div className="mr-auto min-w-0">
        <p className={`font-semibold ${late ? "text-bad" : "text-accent-ink"}`}>{late ? "Was promised" : "Promised"} {label}</p>
        <p className="truncate text-xs text-ink/75" title={text}>{firstName(by)}: {text}</p>
      </div>
      <button className="btn btn-sm" onClick={() => onDone(id)}><Check size={16} className="text-good" aria-hidden="true" /> Done</button>
    </section>
  );
}

function Bubble({ message: m, customer }: { message: Message; customer: string }) {
  if (m.role === "system") return <li className="mx-auto w-fit max-w-full rounded-2xl bg-ink/5 px-3.5 py-1 text-center text-xs text-muted">{m.content}</li>;
  const mine = m.role !== "user";
  const who = m.role === "user" ? firstName(customer) : m.role === "assistant" ? "Fern" : m.author ? firstName(m.author) : "Agent";
  const look = {
    user: "rounded-bl-md border border-line bg-white",
    assistant: "rounded-br-md bg-[#d8f3e0]",
    agent: "brand rounded-br-md text-white",
    note: "rounded-br-md border border-warn/20 bg-warn-soft",
  }[m.role];
  return (
    <li className={`flex items-end gap-2.5 ${mine ? "flex-row-reverse" : ""}`}>
      <Avatar name={who === "Fern" ? who : (m.role === "user" ? customer : (m.author ?? "Agent"))} look={m.role === "user" ? "customer" : m.role === "assistant" ? "bot" : "agent"} size="sm" />
      <div className={`flex min-w-0 max-w-[82%] flex-col ${mine ? "items-end" : "items-start"}`}>
        <p className="mb-1 flex items-center gap-1.5 text-xs text-muted">
          {m.role === "note" && <Lock size={12} aria-hidden="true" />}
          <span className="font-medium text-ink">{who}</span> {m.role === "note" && "note"}
          <time dateTime={m.created_at}>{clock(m.created_at).split(", ").at(-1)}</time>
          {m.role === "assistant" && m.confidence != null && (
            <span className="badge badge-accent h-5 px-2" title={`Read as: ${topic(m.intent)}`}>{percent(m.confidence)} sure</span>
          )}
        </p>
        <div className={`max-w-full rounded-2xl px-4 py-2.5 leading-5 break-words ${look}`}>
          <RichText text={m.content} />
        </div>
      </div>
    </li>
  );
}

const drafts = new Map<string, string>();

const Composer = forwardRef<ThreadHandle, {
  ticket: Ticket;
  others: Viewer[];
  lastSeen: number | undefined;
  onTyping: (on: boolean) => void;
  onSent: () => void;
  onConflict: () => void;
}>(function Composer({ ticket, others, lastSeen, onTyping, onSent, onConflict }, ref) {
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const { staff } = useSession();
  // Unsent text survives moving to another ticket and back, for the person who wrote it.
  const keyFor = (m: "reply" | "note") => `${staff.id}:${ticket.id}:${m}`;
  const key = keyFor(mode);
  const [text, setText] = useState(drafts.get(key) ?? "");
  const [sending, setSending] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [replaced, setReplaced] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  // What the reply promises, and the agent's own word on it.
  const [seen, setSeen] = useState<Awaited<ReturnType<typeof api.readPromise>> | null>(null);
  const [ignored, setIgnored] = useState<string | null>(null);
  const [keeps, setKeeps] = useState<boolean | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef({ content: "", id: "" });

  const reading = mode === "reply" ? text.trim() : "";
  const open = ticket.promise?.id;
  useEffect(() => {
    if (!reading) return setSeen(null);
    let current = true;
    const timer = setTimeout(() => api.readPromise(ticket.id, reading).then((r) => current && setSeen(r), () => {}), 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [reading, ticket.id, open]);
  useEffect(() => setKeeps(null), [open]);
  const found = seen?.promise ?? null;
  const tracked = found !== null && found.text !== ignored;
  // A new promise takes the place of the open one.
  const keeping = keeps ?? seen?.keeps ?? false;

  const write = (value: string) => {
    setText(value);
    drafts.set(key, value);
    onTyping(mode === "reply" && value.trim() !== "");
  };
  const change = (next: "reply" | "note") => {
    setMode(next);
    setText(drafts.get(keyFor(next)) ?? "");
    setSource(null);
    setReplaced(null);
    box.current?.focus();
  };

  async function draft() {
    if (sending || drafting) return;
    setDrafting(true);
    setProblem(null);
    try {
      const d = await api.draft(ticket.id);
      const typed = drafts.get(keyFor("reply")) ?? "";
      setReplaced(typed.trim() && typed !== d.content ? typed : null);
      setMode("reply");
      setText(d.content);
      drafts.set(keyFor("reply"), d.content);
      setSource(d.sources.length ? `From “${d.sources.join("”, “")}”` : "No matching article");
      box.current?.focus();
    } catch (e) {
      setProblem((e as Error).message);
    }
    setDrafting(false);
  }
  useImperativeHandle(ref, () => ({ focus: change, draft }));

  async function send() {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    setProblem(null);
    try {
      if (mode === "note") await api.note(ticket.id, content);
      else {
        attempt.current = attemptFor(attempt.current, content);
        await api.reply(ticket.id, content, lastSeen, attempt.current.id, { track: ignored === null || !content.includes(ignored), ...(keeps !== null && { keeps }) });
        attempt.current = { content: "", id: "" };
      }
      write("");
      setIgnored(null);
      setKeeps(null);
      setSource(null);
      setReplaced(null);
      onSent();
    } catch (e) {
      setProblem((e as Error).message);
      if (e instanceof ApiError && e.status === 409) onConflict();
    }
    setSending(false);
  }

  const typist = others.find((v) => v.typing) ?? others[0];
  return (
    <div className="border-t border-line p-3 sm:px-4">
      <div className="mx-auto max-w-2xl">
        {typist && (
          <p role="status" className="mb-2 rounded-xl bg-warn-soft px-3 py-2 font-medium text-warn">
            {typist.name} {typist.typing ? "is writing a reply" : "has this open too"}
          </p>
        )}
        {problem && <p role="alert" className="mb-2 rounded-xl bg-bad-soft px-3 py-2 text-bad">{problem}</p>}
        <div className={`rounded-2xl border transition-shadow has-[textarea:focus]:border-accent has-[textarea:focus]:ring-3 has-[textarea:focus]:ring-accent/15 ${mode === "note" ? "border-warn/30 bg-warn-soft" : "border-line-strong bg-white"}`}>
          <textarea
            ref={box}
            value={text}
            rows={3}
            maxLength={4000}
            readOnly={sending}
            aria-label={mode === "note" ? "Internal note" : "Reply"}
            placeholder={mode === "note" ? "Only the team sees this" : `Reply to ${firstName(ticket.customer_name)}`}
            onChange={(e) => write(e.target.value)}
            onBlur={() => onTyping(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                send();
              }
            }}
            className="bare block w-full resize-none bg-transparent px-4 pt-3 pb-1 leading-5 placeholder:text-muted"
          />
          {(found || (open && reading)) && (
            <div className="flex flex-wrap gap-2 px-3 pt-1" role="status">
              {found && (tracked ? (
                <span className={`badge h-8 pr-1 pl-3 ${found.closed ? "badge-warn" : "badge-accent"}`}>
                  <CalendarClock size={14} aria-hidden="true" /> Promise for {found.label}{found.closed && ", we're closed"}
                  <button className="grid h-6 w-6 place-items-center rounded-full hover:bg-ink/10" aria-label="Do not track this promise" onClick={() => setIgnored(found.text)}><X size={14} /></button>
                </span>
              ) : (
                <button className="badge h-8 px-3 hover:bg-ink/10" onClick={() => setIgnored(null)}><CalendarClock size={14} aria-hidden="true" /> Track promise</button>
              ))}
              {open && !tracked && (
                <button className={`badge h-8 px-3 ${keeping ? "badge-good" : "hover:bg-ink/10"}`} aria-pressed={keeping} onClick={() => setKeeps(!keeping)}>
                  <CalendarCheck size={14} aria-hidden="true" /> {keeping ? "Keeps the promise" : "Promise stays open"}
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-1 p-2">
            <button className={`btn btn-quiet btn-sm ${mode === "reply" ? "bg-ink/7 text-ink" : ""}`} aria-pressed={mode === "reply"} disabled={sending} onClick={() => change("reply")}>Reply</button>
            <button className={`btn btn-quiet btn-sm ${mode === "note" ? "bg-ink/7 text-ink" : ""}`} aria-pressed={mode === "note"} disabled={sending} onClick={() => change("note")}>Note</button>
            {mode === "reply" && <button className="btn btn-quiet btn-sm text-accent-ink" disabled={sending || drafting} onClick={draft}><Sparkles size={15} aria-hidden="true" /> Draft</button>}
            {replaced !== null && <button className="btn btn-quiet btn-sm" onClick={() => (write(replaced), setReplaced(null), setSource(null))}><RotateCcw size={14} aria-hidden="true" /> My text</button>}
            <span className="min-w-0 truncate px-1 text-xs text-muted">{source}</span>
            <button className="btn btn-primary btn-sm ml-auto" disabled={sending || !text.trim()} onClick={send} title="Ctrl or ⌘ + Enter">
              {mode === "note" ? "Add note" : <>Send <SendHorizontal size={15} aria-hidden="true" /></>}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
