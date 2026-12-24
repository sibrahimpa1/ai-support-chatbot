import { BookOpen, ChartColumn, Check, Inbox, Settings, TriangleAlert, type LucideIcon } from "lucide-react";
import { useEffect, Suspense } from "react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { api } from "../api";
import { initials } from "../format";
import { Mark } from "../Mark";
import { demo } from "../runtime";
import { SessionGate, useSession } from "../session";
import { Loading, MenuItem, Popover, Toasts, usePolling, useToast } from "../ui";

const REPO = "https://github.com/sibrahimpa1/ai-support-chatbot";
const NAV: { to: string; label: string; icon: LucideIcon }[] = [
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
        <div className="flex h-full flex-col-reverse md:flex-row">
          <Rail />
          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <Suspense fallback={<Loading />}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </Toasts>
    </SessionGate>
  );
}

function Rail() {
  const { demo } = useSession();
  const { data: incidents, refresh: recount } = usePolling(api.incidents, 15000);
  useEffect(() => {
    window.addEventListener("incidents-changed", recount);
    return () => window.removeEventListener("incidents-changed", recount);
  }, [recount]);
  const waiting = incidents?.filter((i) => i.status !== "resolved").length ?? 0;
  return (
    <header className="flex h-14 shrink-0 items-stretch bg-forest text-[#c9d6c6] md:h-full md:w-[76px] md:flex-col md:items-center md:py-3">
      <Link to="/dashboard/inbox" aria-label="Fernway" className="mb-3 hidden text-white md:block"><Mark size={30} /></Link>
      <nav aria-label="Main" className="flex flex-1 md:flex-none md:flex-col md:gap-1">
        {NAV.map(({ to, label, icon: Icon }) => (
          <NavLink
            key={to}
            to={`/dashboard/${to}`}
            className={({ isActive }) =>
              `relative flex flex-1 flex-col items-center justify-center gap-1 text-xs md:h-14 md:w-[68px] md:flex-none md:rounded-lg ${
                isActive ? "bg-[#33543f] font-semibold text-white" : "hover:text-white"
              }`
            }
          >
            <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
            {label}
            {to === "incidents" && waiting > 0 && (
              <span className="absolute top-1 left-1/2 ml-1.5 h-4 min-w-4 rounded-full bg-[#f0b64a] px-1 text-center text-xs leading-4 font-semibold text-ink">{waiting}</span>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="flex items-center justify-center max-md:w-14 md:mt-auto md:flex-col md:gap-3">
        {demo && <span className="max-md:hidden"><About /></span>}
        <Me />
      </div>
    </header>
  );
}

function AboutText() {
  return (
    <div className="w-60 space-y-2 p-2.5">
      <p>Fernway and everyone in it are fictional.</p>
      <Link className="link block" to="/">Open the store</Link>
      <a className="link block" href={REPO} target="_blank" rel="noreferrer">Source on GitHub</a>
      {demo && <button className="link block" onClick={demo.startOver}>Start over</button>}
    </div>
  );
}

function About() {
  return <Popover align="rail" className="rounded-md px-1 py-1 text-xs hover:text-white" button="Demo data">{() => <AboutText />}</Popover>;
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
      align="rail"
      label={`${staff.name}, ${away ? "away" : "available"}`}
      className="relative flex h-9 w-9 items-center justify-center rounded-full bg-[#e7dcc0] text-sm font-semibold text-ink"
      button={
        <>
          {initials(staff.name)}
          <span className={`absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-forest ${away ? "bg-[#b9b5a8]" : "bg-[#6fce93]"}`} />
        </>
      }
    >
      {(close) => (
        <>
          <p className="px-2.5 pt-1.5 font-semibold">{staff.name}</p>
          <p className="px-2.5 pb-1.5 text-muted">{away ? "Away" : "Available"}</p>
          <MenuItem onClick={() => (toggle(), close())}>{away ? "Set as available" : "Set as away"}</MenuItem>
          {demo && (
            <div role="group" aria-label="Work as" className="mt-1 border-t border-line pt-1">
              {demo_staff.map((p) => (
                <MenuItem key={p.id} checked={p.id === staff.id} onClick={() => switchTo(p.id)}>
                  <span>{p.name} {p.role === "lead" && <span className="font-normal text-muted">lead</span>}</span>
                  {p.id === staff.id && <Check size={14} />}
                </MenuItem>
              ))}
            </div>
          )}
          {demo && <div className="mt-1 border-t border-line md:hidden"><AboutText /></div>}
          {!demo && <MenuItem onClick={signOut}>Sign out</MenuItem>}
        </>
      )}
    </Popover>
  );
}
