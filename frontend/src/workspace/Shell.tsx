import { BookOpen, ChartColumn, Check, Inbox, LayoutDashboard, LogOut, Moon, RotateCcw, Settings, Store, Sun, TriangleAlert, type LucideIcon } from "lucide-react";
import { Suspense, useEffect } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { api } from "../api";
import { Mark } from "../Mark";
import { demo as live } from "../runtime";
import { SessionGate, useSession } from "../session";
import { Avatar, Loading, MenuItem, Popover, Toasts, usePolling, useToast } from "../ui";

const REPO = "https://github.com/sibrahimpa1/ai-support-chatbot";
const NAV: { to: string; label: string; icon: LucideIcon }[] = [
  { to: "overview", label: "Overview", icon: LayoutDashboard },
  { to: "inbox", label: "Inbox", icon: Inbox },
  { to: "incidents", label: "Incidents", icon: TriangleAlert },
  { to: "knowledge", label: "Knowledge", icon: BookOpen },
  { to: "reports", label: "Reports", icon: ChartColumn },
  { to: "settings", label: "Settings", icon: Settings },
];

export default function Shell() {
  return (
    <SessionGate>
      <Toasts>
        <div className="flex h-full flex-col">
          <TopBar />
          <main className="relative min-h-0 min-w-0 flex-1 overflow-y-auto">
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </main>
          <div className="shrink-0 px-2 pb-2 md:hidden">
            <Nav phone />
          </div>
        </div>
      </Toasts>
    </SessionGate>
  );
}

function TopBar() {
  const { demo } = useSession();
  return (
    <header className="relative z-30 mx-2 mt-2 flex shrink-0 items-center gap-3 rounded-[20px] border border-line bg-white p-2 shadow-card md:mx-4 md:mt-3 lg:mx-8">
      <Link to="/dashboard/overview" className="flex items-center gap-2.5 rounded-xl text-base font-semibold tracking-tight">
        <span className="fresh grid h-9 w-9 place-items-center rounded-xl text-white shadow-accent"><Mark size={20} /></span>
        <span className="whitespace-nowrap md:max-xl:sr-only">Fernway Support</span>
      </Link>
      <div className="mx-auto max-md:hidden"><Nav /></div>
      <div className="flex items-center gap-3 max-md:ml-auto">
        {demo && (
          <span className="max-xl:hidden">
            <Popover className="rounded-lg text-xs text-muted underline underline-offset-3 hover:text-ink" button="Demo data">{() => <About />}</Popover>
          </span>
        )}
        <Me />
      </div>
    </header>
  );
}

function Nav({ phone }: { phone?: boolean }) {
  const { staff } = useSession();
  const page = useLocation().pathname.split("/")[2];
  const { data: incidents, refresh: recount } = usePolling(api.incidents, 15000);
  const { data: tickets } = usePolling(() => api.tickets("active"), 15000);
  useEffect(() => {
    window.addEventListener("incidents-changed", recount);
    return () => window.removeEventListener("incidents-changed", recount);
  }, [recount]);
  const counts: Record<string, [number, string]> = {
    inbox: [tickets?.filter((t) => t.assignee_id === staff.id).length ?? 0, "assigned to you"],
    incidents: [incidents?.filter((i) => i.status !== "resolved").length ?? 0, "open"],
  };
  return (
    <nav aria-label="Main" className={phone ? "flex justify-between rounded-[22px] border border-line bg-white p-1.5 shadow-float" : "flex gap-0.5"}>
      {NAV.filter((n) => !phone || n.to !== "settings").map(({ to, label, icon: Icon }) => {
        const [count, what] = counts[to] ?? [0, ""];
        const active = page === to || (to === "inbox" && page === "conversations");
        return (
          <Link
            key={to}
            to={`/dashboard/${to}`}
            aria-current={active ? "page" : undefined}
            className={`group relative flex items-center font-medium transition-colors ${phone ? "flex-1 flex-col gap-1 rounded-2xl py-1.5 text-xs" : "h-10 gap-2 rounded-full px-3 lg:px-3.5"} ${
              active ? "brand text-white" : "text-muted hover:bg-ink/5 hover:text-ink"
            }`}
          >
            <Icon size={phone ? 20 : 17} strokeWidth={1.9} aria-hidden="true" />
            {label}
            {count > 0 && (
              <span className={`rounded-full bg-soft px-1.5 text-center text-xs leading-5 font-semibold text-accent-ink group-aria-[current]:bg-white min-w-5 ${phone ? "absolute top-0.5 left-1/2 ml-1.5" : ""}`}>
                {count}<span className="sr-only"> {what}</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

const ITEM = "flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-left transition-colors hover:bg-ink/5";

function About() {
  return (
    <>
      <p className="px-3 pt-2 pb-1 text-muted">Fernway and everyone in it are fictional.</p>
      <Link className={ITEM} to="/"><Store size={16} className="text-muted" aria-hidden="true" /> Open the shop</Link>
      <a className={ITEM} href={REPO} target="_blank" rel="noreferrer"><BookOpen size={16} className="text-muted" aria-hidden="true" /> Source on GitHub</a>
      {live && <button className={ITEM} onClick={live.startOver}><RotateCcw size={16} className="text-muted" aria-hidden="true" /> Start over</button>}
    </>
  );
}

function Me() {
  const { staff, demo, demo_staff, switchTo, signOut } = useSession();
  const { data: team, refresh } = usePolling(api.team, 30000);
  const toast = useToast();
  const away = (team?.find((p) => p.id === staff.id) ?? staff).status === "away";

  async function toggle() {
    try {
      const { returned } = await api.setAvailability(away ? "available" : "away");
      refresh();
      toast(away ? "You are available" : returned ? `You are away. ${returned} unanswered went back to the queue` : "You are away");
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
  }

  return (
    <Popover
      label={`${staff.name}, ${away ? "away" : "available"}`}
      className="relative block rounded-full"
      button={
        <>
          <Avatar name={staff.name} look="agent" />
          <span className={`absolute right-0 bottom-0 h-3 w-3 rounded-full border-2 border-white ${away ? "bg-[#9aa79e]" : "bg-[#22c55e]"}`} />
        </>
      }
    >
      {(close) => (
        <>
          <div className="flex items-center gap-3 px-3 py-2">
            <div className="mr-auto">
              <p className="font-semibold">{staff.name}</p>
              <p className="text-xs text-muted">{staff.role === "lead" ? "Team lead" : "Agent"}</p>
            </div>
            <span className={`badge ${away ? "" : "badge-good"}`}>{away ? "Away" : "Available"}</span>
          </div>
          <button className={ITEM} onClick={() => (toggle(), close())}>
            {away ? <Sun size={16} className="text-muted" aria-hidden="true" /> : <Moon size={16} className="text-muted" aria-hidden="true" />} {away ? "Set as available" : "Set as away"}
          </button>
          <Link to="/dashboard/settings" className={`${ITEM} md:hidden`} onClick={close}><Settings size={16} className="text-muted" aria-hidden="true" /> Settings</Link>
          {demo ? (
            <>
              <div role="group" aria-label="Work as" className="mt-1.5 border-t border-line pt-1.5">
                {demo_staff.map((p) => (
                  <MenuItem key={p.id} checked={p.id === staff.id} onClick={() => switchTo(p.id)}>
                    <span className="flex items-center gap-2.5"><Avatar name={p.name} look="agent" size="sm" /> {p.name}</span>
                    {p.id === staff.id ? <Check size={16} /> : p.role === "lead" && <span className="badge">Lead</span>}
                  </MenuItem>
                ))}
              </div>
              <div className="mt-1.5 border-t border-line pt-1.5 xl:hidden"><About /></div>
            </>
          ) : (
            <button className={ITEM} onClick={signOut}><LogOut size={16} className="text-muted" aria-hidden="true" /> Sign out</button>
          )}
        </>
      )}
    </Popover>
  );
}
