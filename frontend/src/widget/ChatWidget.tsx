import { ArrowUp, ChevronLeft, MessageCircle, SquarePen, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, chatApi, uid, type Chat, type Message, type Offer } from "../api";
import { Mark } from "../Mark";
import { RichText } from "../RichText";
import SelfService from "./SelfService";

const STORAGE_KEY = "fernway-chat";
const STARTERS = ["Where is my order?", "How do I return something?", "Talk to a person"];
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

export function savedChat(): Chat | null {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    return saved?.id && saved?.token ? saved : null;
  } catch {
    return null;
  }
}

function save(chat: Chat | null) {
  try {
    if (chat) localStorage.setItem(STORAGE_KEY, JSON.stringify(chat));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable (private mode, iframe sandbox) */
  }
}

interface Props {
  /** "floating" adds a launcher button; "embedded" fills its container (iframe). */
  mode?: "floating" | "embedded";
  defaultOpen?: boolean;
}

export default function ChatWidget({ mode = "floating", defaultOpen = false }: Props) {
  const [open, setOpen] = useState(defaultOpen || mode === "embedded");
  const [chat, setChat] = useState<Chat | null>(savedChat);
  const [messages, setMessages] = useState<Message[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [withTeam, setWithTeam] = useState(false);
  const [agent, setAgent] = useState<string | null>(null);
  const [rated, setRated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [service, setService] = useState<Offer | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  // A message that failed is sent again under the same id, so it can never arrive twice.
  const attempt = useRef({ text: "", id: "" });
  const last = useRef(0);

  const merge = useCallback((incoming: Message[]) => {
    for (const m of incoming) last.current = Math.max(last.current, m.id);
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const fresh = incoming.filter((m) => !seen.has(m.id));
      return fresh.length ? [...prev, ...fresh].sort((a, b) => (a.id < 0 ? 1 : b.id < 0 ? -1 : a.id - b.id)) : prev;
    });
  }, []);

  const reset = useCallback(() => {
    save(null);
    setChat(null);
    setMessages([WELCOME]);
    setWithTeam(false);
    setAgent(null);
    setRated(false);
    setService(null);
    setError(null);
    last.current = 0;
  }, []);

  const sync = useCallback(async () => {
    if (!chat) return;
    try {
      const res = await chatApi.messages(chat, last.current);
      merge(res.messages);
      setWithTeam(res.status === "escalated");
      setAgent(res.agent);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) reset();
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

  useEffect(() => {
    if (open && !service) field.current?.focus();
  }, [open, service]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || waiting) return;
    if (attempt.current.text !== content) attempt.current = { text: content, id: uid() };
    setInput("");
    setError(null);
    const local: Message = { ...WELCOME, id: -Date.now(), role: "user", content };
    setMessages((prev) => [...prev, local]);
    setWaiting(true);
    try {
      const res = await chatApi.send(content, chat, attempt.current.id);
      attempt.current = { text: "", id: "" };
      if (res.token) {
        const opened = { id: res.conversation_id, token: res.token };
        setChat(opened);
        save(opened);
      }
      setMessages((prev) => prev.filter((m) => m.id !== local.id));
      merge([res.user_message, ...(res.reply ? [res.reply] : [])]);
      setWithTeam(res.escalated);
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== local.id));
      setInput(content);
      if (e instanceof ApiError && e.status === 404) {
        reset();
        setError("This chat has ended. Send your message again to start a new one.");
      } else setError((e as Error).message);
    }
    setWaiting(false);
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
      className={`flex flex-col overflow-hidden bg-white text-base ${
        mode === "embedded"
          ? "h-full w-full"
          : "rise fixed inset-x-3 bottom-20 z-40 h-[min(620px,calc(100dvh-6.5rem))] rounded-lg border border-line shadow-xl sm:left-auto sm:right-6 sm:bottom-24 sm:w-[380px]"
      }`}
    >
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4">
        {service ? (
          <button className="btn btn-quiet btn-icon -ml-2" aria-label="Back to the chat" onClick={() => setService(null)}>
            <ChevronLeft size={18} />
          </button>
        ) : (
          <span className="text-pine"><Mark size={22} /></span>
        )}
        <p className="mr-auto font-semibold">{service ? "Your orders" : withTeam ? (agent ? `${agent} from Fernway` : "Fernway team") : "Fern"}</p>
        {!service && chat && (
          <button className="btn btn-quiet btn-icon" title="New chat" aria-label="New chat" onClick={reset}>
            <SquarePen size={16} />
          </button>
        )}
        {mode === "floating" && (
          <button className="btn btn-quiet btn-icon -mr-2" aria-label="Close chat" onClick={() => setOpen(false)}>
            <X size={18} />
          </button>
        )}
      </header>

      {service && chat ? (
        <SelfService chat={chat} offer={service} onClose={() => (setService(null), sync())} />
      ) : (
        <>
          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="log" aria-label="Messages">
            <div className="space-y-3">
              {messages.map((m) => (
                <Bubble key={m.id} message={m} offer={m === lastOffer ? m.meta!.offer! : null} onOffer={startService} />
              ))}
              {waiting && !withTeam && (
                <div role="status" aria-label="Fern is typing" className="flex gap-1 px-1 py-2">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="typing-dot h-1.5 w-1.5 rounded-full bg-muted" style={{ animationDelay: `${i * 0.2}s` }} />
                  ))}
                </div>
              )}
            </div>
            {messages.length === 1 && !waiting && (
              <div className="mt-4 flex flex-col items-start gap-2">
                {STARTERS.map((q) => (
                  <button key={q} className="btn h-9 text-pine" onClick={() => send(q)}>{q}</button>
                ))}
              </div>
            )}
            {answered && !withTeam && !waiting && (
              <div className="mt-4 flex items-center gap-1 text-sm">
                {rated ? (
                  <span className="text-muted">Thank you</span>
                ) : (
                  [true, false].map((good) => (
                    <button
                      key={String(good)}
                      className="btn btn-quiet btn-icon"
                      aria-label={good ? "This helped" : "This did not help"}
                      title={good ? "This helped" : "This did not help"}
                      onClick={() => chat && chatApi.feedback(chat, good).then(() => setRated(true), () => setError("Could not save your rating"))}
                    >
                      {good ? <ThumbsUp size={16} /> : <ThumbsDown size={16} />}
                    </button>
                  ))
                )}
                <button className="btn btn-quiet ml-auto" onClick={askForPerson}>Talk to a person</button>
              </div>
            )}
          </div>

          {error && <p role="alert" className="bg-late-bg px-4 py-2 text-sm text-late">{error}</p>}
          <form
            className="flex items-end gap-2 border-t border-line p-3"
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
              className="field max-h-28 min-h-10 flex-1 resize-none py-2 text-base [field-sizing:content]"
            />
            <button className="btn btn-primary h-10 w-10 px-0" disabled={!input.trim() || waiting} aria-label="Send">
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
        className="fixed right-4 bottom-4 z-40 flex h-13 w-13 items-center justify-center rounded-full bg-forest text-white shadow-lg hover:bg-pine-dark sm:right-6 sm:bottom-6"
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
    <button className="btn mt-2 h-9 border-pine font-semibold text-pine" onClick={() => onOffer(offer)}>{OFFER_LABEL[offer.kind]}</button>
  );
  if (m.role === "system") {
    return <div className="text-center text-sm text-muted"><p>{m.content}</p>{button}</div>;
  }
  const mine = m.role === "user";
  return (
    <div className={mine ? "flex justify-end" : ""}>
      <div className="max-w-[88%]">
        {m.role === "agent" && <p className="mb-0.5 text-sm font-semibold">{m.author ?? "Fernway"}</p>}
        <div className={`rounded-lg px-3 py-2 break-words ${mine ? "bg-pine text-white" : m.role === "agent" ? "border border-line bg-white" : "bg-ground"}`}>
          <RichText text={m.content} />
        </div>
        {m.role === "assistant" && m.sources.length > 0 && <p className="mt-1 text-xs text-muted">From “{m.sources.join("”, “")}”</p>}
        {button}
      </div>
    </div>
  );
}
