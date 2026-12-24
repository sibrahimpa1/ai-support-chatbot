import { X } from "lucide-react";
import {
  createContext, useCallback, useContext, useEffect, useId, useRef, useState,
  type ReactNode, type RefObject,
} from "react";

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
      <div role="status" className="pointer-events-none fixed inset-x-0 top-4 z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rise pointer-events-auto flex max-w-md items-center gap-3 rounded-md px-4 py-2.5 text-white shadow-lg ${t.bad ? "bg-late" : "bg-forest"}`}
          >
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
            <button aria-label="Dismiss" onClick={() => close(t.id)}>
              <X size={14} />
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
      className={`m-auto max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] rounded-lg bg-white p-0 text-ink shadow-xl ${wide ? "max-w-3xl" : "max-w-md"}`}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 id={id} className="text-base font-semibold">{title}</h2>
        <button className="btn btn-quiet btn-icon -mr-2" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      <div className="p-5">{children}</div>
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
  align?: "left" | "right" | "rail";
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
        <div data-panel className={`rise absolute z-40 min-w-52 rounded-lg border border-line bg-white p-1 text-ink shadow-lg ${align === "rail" ? "right-0 bottom-full mb-2 md:right-auto md:bottom-0 md:left-full md:mb-0 md:ml-3" : align === "right" ? "right-0 mt-1" : "left-0 mt-1"}`}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ onClick, children, checked }: { onClick: () => void; children: ReactNode; checked?: boolean }) {
  return (
    <button onClick={onClick} aria-current={checked || undefined} className={`flex w-full items-center justify-between gap-4 rounded-sm px-2.5 py-1.5 text-left hover:bg-tint ${checked ? "font-semibold" : ""}`}>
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
    <div role="tablist" aria-label={label} className="-mx-1 flex gap-1 overflow-x-auto px-1 py-0.5">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`rounded-md px-2 py-1 text-sm whitespace-nowrap ${value === t.id ? "bg-tint font-semibold text-ink" : "text-muted hover:text-ink"}`}
        >
          {t.label}
          {t.count != null && <span className="ml-1 font-normal tabular-nums text-muted">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-12 text-center text-muted">{children}</div>;
}

export function Failed({ error, retry }: { error: string; retry: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-center gap-3 px-4 py-8">
      <span>{error}</span>
      <button className="btn" onClick={retry}>Try again</button>
    </div>
  );
}

export function Loading() {
  return <div role="status" aria-label="Loading" className="px-4 py-12 text-center text-muted">Loading</div>;
}
