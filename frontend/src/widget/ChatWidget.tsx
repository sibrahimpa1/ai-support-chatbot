import { ArrowUp, BookOpen, CalendarClock, ChevronLeft, MessageCircle, Package, RotateCcw, ShieldCheck, SquarePen, ThumbsDown, ThumbsUp, Undo2, UserRound, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, attemptFor, chatApi, type Chat, type Message, type Offer } from "../api";
import { Mark } from "../Mark";
import { RichText } from "../RichText";
import { Avatar } from "../ui";
import SelfService from "./SelfService";

const STORAGE_KEY = "fernway-chat";
const PREVIOUS_KEY = "fernway-chat-previous";
const STARTERS: [string, LucideIcon][] = [["Where is my order?", Package], ["How do I return something?", RotateCcw], ["Talk to a person", UserRound]];
const OFFER_LABEL: Record<Offer["kind"], string> = {
  cancel_order: "Cancel an order",
  change_address: "Change the address",
  refund: "Request a refund",
  track: "See order details",
  verify: "Confirm it's me",
};

const WELCOME: Message = {
  id: 0,
  role: "assistant",
  content: "Hi, I'm Fern, Fernway's assistant. What can I help with?",
  sources: [],
  created_at: "",
  author: null,
  meta: null,
};

export function savedChat(key = STORAGE_KEY): Chat | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return saved?.id && saved?.token ? saved : null;
  } catch {
    return null;
  }
}

function save(chat: Chat | null, key = STORAGE_KEY) {
  try {
    if (chat) localStorage.setItem(key, JSON.stringify(chat));
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable (private mode, iframe sandbox) */
  }
}

/** Text put into the message box from outside. `at` tells the same question asked twice apart. */
export interface Question {
  text: string;
  at: number;
}

interface Props {
  /** "floating" adds a launcher button; "embedded" fills its container (iframe). */
  mode?: "floating" | "embedded";
  defaultOpen?: boolean;
  question?: Question | null;
  onOpenChange?: (open: boolean) => void;
}

export default function ChatWidget({ mode = "floating", defaultOpen = false, question, onOpenChange }: Props) {
  const [open, setOpen] = useState(defaultOpen || mode === "embedded");
  const [chat, setChat] = useState<Chat | null>(() => savedChat());
  // A chat the team still has open, left by starting a new one.
  const [previous, setPrevious] = useState<Chat | null>(() => savedChat(PREVIOUS_KEY));
  const [messages, setMessages] = useState<Message[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [withTeam, setWithTeam] = useState(false);
  const [agent, setAgent] = useState<string | null>(null);
  const [promise, setPromise] = useState<string | null>(null);
  const [rated, setRated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [service, setService] = useState<Offer | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const attempt = useRef({ content: "", id: "" });
  const last = useRef(0);
  // Answers that arrive after the chat was changed belong to the old one.
  const turn = useRef(0);
  const busy = useRef(false);

  const merge = useCallback((incoming: Message[]) => {
    for (const m of incoming) last.current = Math.max(last.current, m.id);
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !seen.has(m.id));
      return fresh.length ? [...prev, ...fresh].sort((a, b) => (a.id < 0 ? 1 : b.id < 0 ? -1 : a.id - b.id)) : prev;
    });
  }, []);

  const reset = useCallback((next: Chat | null = null) => {
    turn.current++;
    busy.current = false;
    save(next);
    setChat(next);
    setWaiting(false);
    setMessages([WELCOME]);
    setWithTeam(false);
    setAgent(null);
    setPromise(null);
    setRated(false);
    setService(null);
    setError(null);
    last.current = 0;
  }, []);

  const sync = useCallback(async () => {
    // While an answer is on its way, that request brings the new messages.
    if (!chat || busy.current) return;
    const mine = turn.current;
    try {
      const res = await chatApi.messages(chat, last.current);
      if (mine !== turn.current || busy.current) return;
      merge(res.messages);
      setWithTeam(res.status === "escalated");
      setAgent(res.agent);
      setPromise(res.promise);
    } catch (e) {
      if (mine === turn.current && e instanceof ApiError && e.status === 404) reset();
    }
  }, [chat, merge, reset]);

  // Quick while a person is answering, slow otherwise: a message about a known problem can still arrive.
  useEffect(() => {
    if (!open) return;
    sync();
    const timer = setInterval(() => document.hidden || sync(), withTeam ? 3000 : 15000);
    return () => clearInterval(timer);
  }, [open, sync, withTeam]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, waiting, open, service]);

  useEffect(() => onOpenChange?.(open), [open, onOpenChange]);

  useEffect(() => {
    if (!question) return;
    setOpen(true);
    setService(null);
    setInput(question.text);
    field.current?.focus();
  }, [question]);

  useEffect(() => {
    if (open && !service) field.current?.focus();
  }, [open, service]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || waiting) return;
    attempt.current = attemptFor(attempt.current, content);
    const mine = turn.current;
    busy.current = true;
    setInput("");
    setError(null);
    const local: Message = { ...WELCOME, id: -Date.now(), role: "user", content };
    setMessages((prev) => [...prev, local]);
    setWaiting(true);
    try {
      const res = await chatApi.send(content, chat, attempt.current.id);
      if (mine !== turn.current) return;
      attempt.current = { content: "", id: "" };
      if (res.token) {
        const opened = { id: res.conversation_id, token: res.token };
        setChat(opened);
        save(opened);
      }
      setMessages((prev) => prev.filter((m) => m.id !== local.id));
      merge([res.user_message, ...(res.reply ? [res.reply] : [])]);
      setWithTeam(res.escalated);
    } catch (e) {
      if (mine !== turn.current) return;
      setMessages((prev) => prev.filter((m) => m.id !== local.id));
      setInput(content);
      if (e instanceof ApiError && e.status === 404) {
        reset();
        setError("This chat has ended. Send your message again to start a new one.");
      } else setError((e as Error).message);
    }
    busy.current = false;
    setWaiting(false);
  }

  function startNew() {
    if (withTeam && chat) {
      setPrevious(chat);
      save(chat, PREVIOUS_KEY);
    }
    reset();
  }
  function goBack() {
    reset(previous);
    setPrevious(null);
    save(null, PREVIOUS_KEY);
  }

  async function askForPerson() {
    if (!chat) return send("I want to talk to a person");
    try {
      await chatApi.escalate(chat);
      setWithTeam(true);
      sync();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  /** Order actions need a chat to belong to. */
  async function startService(offer: Offer) {
    if (!chat) await send(OFFER_LABEL[offer.kind]);
    setService(offer);
  }

  const answered = messages.some((m) => m.role === "assistant" && m.id > 0);
  const lastOffer = [...messages].reverse().find((m) => m.meta?.offer);

  const panel = (
    <div
      role={mode === "floating" ? "dialog" : undefined}
      aria-label="Fernway support chat"
      onKeyDown={(e) => {
        if (e.key === "Escape" && mode === "floating") {
          setOpen(false);
          launcher.current?.focus();
        }
      }}
      className={`flex flex-col overflow-hidden bg-white text-[15px] ${
        mode === "embedded"
          ? "h-full w-full"
          : "rise fixed inset-x-3 bottom-20 z-40 h-[min(680px,calc(100dvh-6.5rem))] sm:h-[min(680px,calc(100dvh-11.5rem))] rounded-3xl border border-line shadow-float sm:left-auto sm:right-6 sm:bottom-24 sm:w-[396px] lg:right-8"
      }`}
    >
      <header className="brand flex shrink-0 items-center gap-3 px-4 py-3.5 text-white">
        {service ? (
          <button className="btn btn-clear btn-icon border-transparent" aria-label="Back to the chat" onClick={() => setService(null)}>
            <ChevronLeft size={20} />
          </button>
        ) : (
          <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/18 text-sm font-semibold">
            {withTeam && agent ? agent[0] : <Mark size={22} />}
            <span className="absolute right-0 bottom-0 h-3 w-3 rounded-full border-2 border-accent-deep bg-accent-fresh" />
          </span>
        )}
        <div className="mr-auto min-w-0">
          <p className="truncate text-base leading-5 font-semibold">{service ? "Your orders" : withTeam ? (agent ?? "Fernway team") : "Fern"}</p>
          {!service && <p className="text-xs">{withTeam ? "Support team" : "Virtual assistant"}</p>}
        </div>
        {!service && chat && (
          <button className="btn btn-clear btn-icon border-transparent bg-transparent" title="New chat" aria-label="New chat" onClick={startNew}>
            <SquarePen size={18} />
          </button>
        )}
        {mode === "floating" && (
          <button className="btn btn-clear btn-icon -mr-1 border-transparent bg-transparent" aria-label="Close chat" onClick={() => setOpen(false)}>
            <X size={20} />
          </button>
        )}
      </header>

      {service && chat ? (
        <SelfService chat={chat} offer={service} onClose={() => (setService(null), sync())} />
      ) : (
        <>
          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-well px-4 py-5" role="log" aria-label="Messages">
            <div className="space-y-3">
              {messages.map((m) => (
                <Bubble key={m.id} message={m} offer={m === lastOffer ? m.meta!.offer! : null} onOffer={startService} />
              ))}
              {waiting && !withTeam && (
                <div role="status" aria-label="Fern is typing" className="ml-9 flex w-fit gap-1 rounded-2xl rounded-bl-md border border-line bg-white px-4 py-3.5">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="typing-dot h-1.5 w-1.5 rounded-full bg-muted" style={{ animationDelay: `${i * 0.2}s` }} />
                  ))}
                </div>
              )}
            </div>
            {messages.length === 1 && !waiting && (
              <div className="mt-4 ml-9 flex flex-col items-start gap-2">
                {previous && !chat && (
                  <button className="btn btn-primary rounded-full" onClick={goBack}><Undo2 size={16} aria-hidden="true" /> Back to the team chat</button>
                )}
                {STARTERS.map(([q, Icon]) => (
                  <button key={q} className="btn rounded-full border-accent/25 text-accent-ink hover:bg-soft" onClick={() => send(q)}><Icon size={16} aria-hidden="true" /> {q}</button>
                ))}
              </div>
            )}
            {answered && !withTeam && !waiting && (
              <div className="mt-3 ml-9 flex items-center gap-1 text-sm">
                {rated ? (
                  <span className="text-muted">Thank you</span>
                ) : (
                  [true, false].map((good) => (
                    <button
                      key={String(good)}
                      className="btn btn-quiet btn-sm btn-icon"
                      aria-label={good ? "This helped" : "This did not help"}
                      title={good ? "This helped" : "This did not help"}
                      onClick={() => chat && chatApi.feedback(chat, good).then(() => setRated(true), () => setError("Could not save your rating"))}
                    >
                      {good ? <ThumbsUp size={16} /> : <ThumbsDown size={16} />}
                    </button>
                  ))
                )}
                <button className="btn btn-quiet btn-sm ml-auto" onClick={askForPerson}><UserRound size={15} aria-hidden="true" /> Talk to a person</button>
              </div>
            )}
          </div>

          {promise && (
            <p role="status" className="flex items-center gap-2 border-t border-line bg-soft px-4 py-2.5 text-sm font-medium text-accent-ink">
              <CalendarClock size={16} className="shrink-0" aria-hidden="true" /> You will hear from us by {promise}
            </p>
          )}
          {error && <p role="alert" className="bg-bad-soft px-4 py-2.5 text-sm text-bad">{error}</p>}
          <form
            className="flex items-end gap-2 border-t border-line bg-white p-3"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <textarea
              ref={field}
              rows={1}
              value={input}
              maxLength={2000}
              aria-label="Message"
              placeholder="Write a message"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send(input);
                }
              }}
              className="field max-h-28 min-h-11 flex-1 resize-none rounded-[22px] px-4 text-[15px] [field-sizing:content]"
            />
            <button className="btn btn-primary h-11 w-11 rounded-full px-0" disabled={!input.trim() || waiting} aria-label="Send">
              <ArrowUp size={18} />
            </button>
          </form>
        </>
      )}
    </div>
  );

  if (mode === "embedded") return panel;
  return (
    <>
      {open && panel}
      <button
        ref={launcher}
        onClick={() => setOpen((o) => !o)}
        className="fixed right-4 bottom-4 z-40 flex h-14 w-14 items-center justify-center rounded-full brand text-white shadow-float transition-transform hover:scale-105 sm:right-6 sm:bottom-6 lg:right-8"
        aria-label={open ? "Close chat" : "Open chat"}
        aria-expanded={open}
      >
        {open ? <X size={22} /> : <MessageCircle size={24} />}
      </button>
    </>
  );
}

function Bubble({ message: m, offer, onOffer }: { message: Message; offer: Offer | null; onOffer: (o: Offer) => void }) {
  const button = offer && (
    <button className="btn btn-primary mt-2" onClick={() => onOffer(offer)}><ShieldCheck size={16} aria-hidden="true" /> {OFFER_LABEL[offer.kind]}</button>
  );
  if (m.role === "system") {
    return <div className="py-1 text-center text-xs text-muted"><p>{m.content}</p>{button}</div>;
  }
  if (m.role === "user") {
    return (
      <div className="brand ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 break-words text-white">
        <RichText text={m.content} />
      </div>
    );
  }
  const person = m.role === "agent";
  return (
    <div className="flex items-end gap-2">
      <Avatar name={m.author ?? "Fernway"} look={person ? "agent" : "bot"} size="sm" />
      <div className="max-w-[85%] min-w-0">
        {person && <p className="mb-1 text-xs font-medium text-muted">{m.author ?? "Fernway"}</p>}
        <div className="rounded-2xl rounded-bl-md border border-line bg-white px-4 py-2.5 break-words">
          <RichText text={m.content} />
          {m.role === "assistant" && m.sources.length > 0 && (
            <p className="mt-2.5 flex items-start gap-1.5 border-t border-line pt-2 text-xs text-accent-ink">
              <BookOpen size={14} className="mt-px shrink-0" aria-hidden="true" /> {m.sources.join(", ")}
            </p>
          )}
        </div>
        {button}
      </div>
    </div>
  );
}
