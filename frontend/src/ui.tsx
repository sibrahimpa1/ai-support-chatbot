import { CircleCheck, CloudOff, Inbox, Search, X, type LucideIcon } from "lucide-react";
import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState,
  type ReactNode, type RefObject,
} from "react";
import { initials } from "./format";
import { Mark } from "./Mark";

/** Loads data and refreshes it on an interval while the tab is visible. */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const turn = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => load(), deps);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const next = await run();
      // An older, slower answer never overwrites a newer one.
      if (mine === turn.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (mine === turn.current) setError(e instanceof Error ? e.message : "Request failed");
    }
  }, [run]);

  useEffect(() => {
    setData(null);
    refresh();
    const timer = setInterval(() => document.hidden || refresh(), intervalMs);
    return () => {
      turn.current++;
      clearInterval(timer);
    };
  }, [refresh, intervalMs]);

  return { data, error, refresh, setData };
}

// Toasts ---------------------------------------------------------------------

interface Toast {
  id: number;
  text: string;
  undo?: () => void;
  bad?: boolean;
}
const ToastContext = createContext<(text: string, options?: { undo?: () => void; bad?: boolean }) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Toasts({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const close = (id: number) => setToasts((all) => all.filter((t) => t.id !== id));
  const show = useCallback((text: string, options = {}) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all.slice(-2), { id, text, ...options }]);
    setTimeout(() => close(id), 8000);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div role="status" className="pointer-events-none fixed inset-x-0 top-3 z-50 md:top-20 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rise pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl px-4 py-3 text-white shadow-float ${t.bad ? "bg-bad" : "bg-ink"}`}
          >
            {!t.bad && <CircleCheck size={18} className="shrink-0 text-accent-fresh" aria-hidden="true" />}
            <span>{t.text}</span>
            {t.undo && (
              <button
                className="font-semibold underline underline-offset-2"
                onClick={() => {
                  t.undo?.();
                  close(t.id);
                }}
              >
                Undo
              </button>
            )}
            <button aria-label="Dismiss" className="-m-1 rounded-lg p-1" onClick={() => close(t.id)}>
              <X size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// Dialog -----------------------------------------------------------------------

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className={`m-auto max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] rounded-3xl bg-white p-0 text-ink shadow-float ${wide ? "max-w-3xl" : "max-w-md"}`}
    >
      <div className="flex items-center justify-between gap-4 px-6 pt-5">
        <h2 id={id} className="text-xl">{title}</h2>
        <button className="btn btn-quiet btn-icon -mr-2" aria-label="Close" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className="px-6 pt-4 pb-6">{children}</div>
    </dialog>
  );
}

// Menu -------------------------------------------------------------------------

function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => ref.current?.contains(e.target as Node) || close();
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      ref.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open, close, ref]);
}

/** A button that opens a small panel. Arrow keys move between the panel's buttons. */
export function Popover({ button, label, className, align = "right", children }: {
  button: ReactNode;
  label?: string;
  className?: string;
  align?: "left" | "right";
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  return (
    <div
      ref={ref}
      className="relative"
      onKeyDown={(e) => {
        if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
        e.preventDefault();
        const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-panel] :is(button, a):not(:disabled)") ?? [])];
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }}
    >
      <button aria-expanded={open} aria-label={label} title={label} className={className} onClick={() => setOpen((o) => !o)}>
        {button}
      </button>
      {open && (
        <div data-panel className={`rise absolute z-40 mt-2 max-h-[70dvh] min-w-60 overflow-y-auto rounded-2xl border border-line bg-white p-1.5 text-ink shadow-float ${align === "right" ? "right-0" : "left-0"}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, checked }: { onClick: () => void; children: ReactNode; checked?: boolean }) {
  return (
    <button onClick={onClick} aria-current={checked || undefined} className={`flex w-full items-center justify-between gap-4 min-h-10 rounded-xl px-3 py-1.5 text-left transition-colors hover:bg-ink/5 ${checked ? "bg-soft font-semibold" : ""}`}>
      {children}
    </button>
  );
}

// Small pieces -------------------------------------------------------------------

export function Tabs<T extends string>({ value, onChange, items, label }: {
  value: T;
  onChange: (value: T) => void;
  items: { id: T; label: string; count?: number }[];
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-ink/7 p-1 [scrollbar-width:none]">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-2.5 text-[13px] font-medium whitespace-nowrap transition ${value === t.id ? "bg-white text-ink shadow-sm" : "text-muted hover:text-ink"}`}
        >
          {t.label}
          {t.count != null && <span className={`text-xs tabular-nums ${value === t.id ? "text-accent-ink" : ""}`}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Page({ title, sub, actions, children }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto grid max-w-[1400px] gap-5 px-4 pt-6 pb-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="mr-auto min-w-0">
          <h1>{title}</h1>
          {sub && <p className="mt-0.5 text-muted">{sub}</p>}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/** The heading of a card: an icon coin in a pill. */
export function Chip({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <h2 className="inline-flex items-center gap-2 rounded-full border border-accent/20 bg-soft py-0.75 pr-3.5 pl-0.75 text-[13px] tracking-normal">
      <span className="brand grid h-6 w-6 place-items-center rounded-full text-white"><Icon size={13} strokeWidth={2.2} aria-hidden="true" /></span>
      {children}
    </h2>
  );
}

export function CardHead({ icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-16 flex-wrap items-center gap-3 border-b border-line px-6 py-3">
      <Chip icon={icon}>{title}</Chip>
      {children}
    </div>
  );
}

export function Avatar({ name, look = "customer", size = "md" }: { name: string; look?: "customer" | "agent" | "bot"; size?: "sm" | "md" | "lg" }) {
  const box = { sm: "h-7 w-7 text-xs", md: "h-9 w-9 text-xs", lg: "h-12 w-12 text-base" }[size];
  const tone = { customer: "bg-ink/7 text-ink", agent: "bg-soft text-accent-ink", bot: "brand text-white" }[look];
  return (
    <span className={`grid shrink-0 place-items-center rounded-full font-semibold ${box} ${tone}`} aria-hidden="true">
      {look === "bot" ? <Mark size={{ sm: 15, md: 18, lg: 24 }[size]} /> : initials(name)}
    </span>
  );
}

export function SearchField({ inputRef, label, value, onChange, className = "" }: {
  inputRef?: RefObject<HTMLInputElement | null>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <Search size={16} className="absolute top-3 left-3.5 text-muted" aria-hidden="true" />
      <input ref={inputRef} type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={label} aria-label={label} className="field w-full pl-10" />
    </div>
  );
}

export const Bar = ({ share, className = "fresh" }: { share: number; className?: string }) => (
  <span className="block h-2 flex-1 overflow-hidden rounded-full bg-ink/8" aria-hidden="true">
    <span className={`block h-full rounded-full ${className}`} style={{ width: `${Math.min(100, share * 100)}%` }} />
  </span>
);

export function Empty({ icon: Icon = Inbox, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-14 text-center text-muted">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-soft text-accent-ink"><Icon size={22} aria-hidden="true" /></span>
      {children}
    </div>
  );
}

export function Failed({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-14 text-center">
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-bad-soft text-bad"><CloudOff size={22} aria-hidden="true" /></span>
      {error}
      <button className="btn" onClick={retry}>Try again</button>
    </div>
  );
}

export function Loading() {
  return (
    <div role="status" aria-label="Loading" className="grid gap-3 p-5">
      {[70, 100, 85].map((w) => <span key={w} className="h-4 animate-pulse rounded-full bg-ink/7" style={{ width: `${w}%` }} />)}
    </div>
  );
}
