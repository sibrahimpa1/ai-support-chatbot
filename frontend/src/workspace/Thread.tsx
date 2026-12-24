import { ArrowLeft } from "lucide-react";
import { forwardRef, Fragment, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { ApiError, api, uid, type Message, type Priority, type Ticket, type Viewer } from "../api";
import { clock, firstName, percent, topic } from "../format";
import { RichText } from "../RichText";
import { Failed, Loading, usePolling, useToast } from "../ui";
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
  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [count]);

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
      <header className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-white px-4 py-2">
        <button className="btn btn-quiet btn-icon -ml-2 md:hidden" aria-label="Back to the list" onClick={onBack}>
          <ArrowLeft size={16} />
        </button>
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-lg leading-6 font-semibold">{data.customer_name}</h1>
          <p className="truncate text-xs text-muted">{ticket ? `#${ticket.id} · ${ticket.reason.split(/ \(| \//)[0]}` : topic(data.intent)}</p>
        </div>
        {ticket ? (
          <div className="flex items-center gap-2">
            <select
              aria-label="Priority"
              className="field max-sm:hidden"
              value={ticket.priority}
              onChange={(e) => change(() => api.updateTicket(ticket.id, { priority: e.target.value as Priority, version: ticket.version }))}
            >
              {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select>
            <AssignMenu
              label={ticket.assignee ? firstName(ticket.assignee) : "Assign"}
              current={ticket.assignee_id}
              onPick={(person) => change(() => api.assign(ticket.id, person, ticket.version))}
            />
            {ticket.status === "resolved" ? (
              <button className="btn" onClick={() => change(() => api.updateTicket(ticket.id, { status: "in_progress" }))}>Reopen</button>
            ) : (
              <button className="btn" onClick={() => onResolve(ticket)}>Resolve</button>
            )}
            {detailsButton}
          </div>
        ) : (
          <button className="btn" onClick={() => change(() => api.takeOver(conversationId))}>Take over</button>
        )}
      </header>

      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <ol className="mx-auto max-w-2xl space-y-4">
          {data.messages.map((m, i) => (
            <Fragment key={m.id}>
              {newDay(data.messages[i - 1], m) && (
                <li className="text-center text-xs text-muted">{new Date(m.created_at).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</li>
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

const newDay = (a: Message | undefined, b: Message) => a != null && a.created_at.slice(0, 10) !== b.created_at.slice(0, 10);

function Bubble({ message: m, customer }: { message: Message; customer: string }) {
  if (m.role === "system") return <li className="text-center text-xs text-muted">{m.content}</li>;
  const mine = m.role !== "user";
  const who = m.role === "user" ? firstName(customer) : m.role === "assistant" ? "Fern" : m.author ? firstName(m.author) : "Agent";
  const look = {
    user: "bg-ground border-ground",
    assistant: "bg-fern border-fern",
    agent: "bg-pine border-pine text-white",
    note: "bg-soon-bg border-[#ecdcb4]",
  }[m.role];
  return (
    <li className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
      <p className="mb-1 text-xs text-muted">
        <span className="font-medium text-ink">{who}</span> {m.role === "note" && "note "}
        <time dateTime={m.created_at}>{clock(m.created_at).split(", ").at(-1)}</time>
        {m.role === "assistant" && m.confidence != null && (
          <span title={`Read as: ${topic(m.intent)}`}> · {percent(m.confidence)} sure</span>
        )}
      </p>
      <div className={`max-w-[85%] rounded-lg border px-3 py-2 leading-5 break-words ${look}`}>
        <RichText text={m.content} />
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
  const key = `${ticket.id}:${mode}`;
  // Unsent text survives moving to another ticket and back.
  const [text, setText] = useState(drafts.get(key) ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const attempt = useRef(uid());

  const write = (value: string) => {
    setText(value);
    drafts.set(key, value);
    onTyping(mode === "reply" && value.trim() !== "");
  };
  const change = (next: "reply" | "note") => {
    setMode(next);
    setText(drafts.get(`${ticket.id}:${next}`) ?? "");
    setSource(null);
    box.current?.focus();
  };

  async function draft() {
    setBusy(true);
    setProblem(null);
    try {
      const d = await api.draft(ticket.id);
      setMode("reply");
      setText(d.content);
      drafts.set(`${ticket.id}:reply`, d.content);
      setSource(d.sources.length ? `From “${d.sources.join("”, “")}”` : "No matching article");
      box.current?.focus();
    } catch (e) {
      setProblem((e as Error).message);
    }
    setBusy(false);
  }
  useImperativeHandle(ref, () => ({ focus: change, draft }));

  async function send() {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (mode === "note") await api.note(ticket.id, content);
      else await api.reply(ticket.id, content, lastSeen, attempt.current);
      attempt.current = uid();
      write("");
      setSource(null);
      onSent();
    } catch (e) {
      setProblem((e as Error).message);
      if (e instanceof ApiError && e.status === 409) onConflict();
    }
    setBusy(false);
  }

  const typist = others.find((v) => v.typing) ?? others[0];
  return (
    <div className="border-t border-line bg-white px-4 py-3">
      <div className="mx-auto max-w-2xl">
        {typist && (
          <p role="status" className="mb-2 rounded-md bg-soon-bg px-3 py-1.5 font-medium text-soon">
            {typist.name} {typist.typing ? "is writing a reply" : "has this open too"}
          </p>
        )}
        {problem && <p role="alert" className="mb-2 rounded-md bg-late-bg px-3 py-1.5 text-late">{problem}</p>}
        <div className={`rounded-lg border has-[textarea:focus]:border-pine has-[textarea:focus]:ring-1 has-[textarea:focus]:ring-pine ${mode === "note" ? "border-[#e0cc98] bg-soon-bg" : "border-[#b5ac97] bg-white"}`}>
          <textarea
            ref={box}
            value={text}
            rows={3}
            maxLength={4000}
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
            className="bare block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 leading-5 placeholder:text-muted"
          />
          <div className="flex items-center gap-1 p-1.5">
            <button className={`btn btn-quiet ${mode === "reply" ? "font-semibold text-ink" : ""}`} aria-pressed={mode === "reply"} onClick={() => change("reply")}>Reply</button>
            <button className={`btn btn-quiet ${mode === "note" ? "font-semibold text-ink" : ""}`} aria-pressed={mode === "note"} onClick={() => change("note")}>Note</button>
            {mode === "reply" && <button className="btn btn-quiet" disabled={busy} onClick={draft}>Draft</button>}
            <span className="min-w-0 truncate px-1 text-xs text-muted">{source}</span>
            <button className="btn btn-primary ml-auto" disabled={busy || !text.trim()} onClick={send} title="Ctrl or ⌘ + Enter">
              {mode === "note" ? "Add note" : "Send"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
