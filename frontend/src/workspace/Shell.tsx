import { Check, ChevronDown } from "lucide-react";
import { Suspense } from "react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { api } from "../api";
import { firstName, initials } from "../format";
import { Mark } from "../Mark";
import { SessionGate, useSession } from "../session";
import { Loading, MenuItem, Popover, Toasts, usePolling, useToast } from "../ui";

const REPO = "https://github.com/sibrahimpa1/ai-support-chatbot";
const NAV = [
  { to: "/dashboard/inbox", label: "Inbox" },
  { to: "/dashboard/knowledge", label: "Knowledge" },
  { to: "/dashboard/reports", label: "Reports" },
  { to: "/dashboard/settings", label: "Settings" },
];

export default function Shell() {
  return (
    <SessionGate>
      <Toasts>
        <Frame />
      </Toasts>
    </SessionGate>
  );
}

function Frame() {
  const tab = ({ isActive }: { isActive: boolean }) =>
    `flex h-full items-center border-b-2 px-3 text-sm max-md:flex-1 max-md:justify-center max-md:border-b-0 max-md:border-t-2 max-md:px-1 ${
      isActive ? "border-[#8fd0a8] font-semibold text-white" : "border-transparent text-[#bfd3c6] hover:text-white"
    }`;
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-6 bg-forest px-4 text-white">
        <Link to="/dashboard/inbox" className="flex items-center gap-2 text-base font-semibold">
          <Mark /> Fernway
        </Link>
        <nav aria-label="Main" className="hidden h-full md:flex">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} className={tab}>{n.label}</NavLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <DemoChip />
          <Me />
        </div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
      <nav aria-label="Main" className="flex h-12 shrink-0 bg-forest md:hidden">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} className={tab}>{n.label}</NavLink>
        ))}
      </nav>
    </div>
  );
}

function DemoChip() {
  const { demo } = useSession();
  if (!demo) return null;
  return (
    <Popover className="h-7 rounded-md px-2 text-xs text-[#bfd3c6] hover:text-white" button="Demo data">
      {() => (
        <div className="w-60 space-y-2 p-2.5">
          <p>Fernway and everyone in it are fictional.</p>
          <Link className="link block" to="/">Open the store</Link>
          <a className="link block" href={REPO} target="_blank" rel="noreferrer">Source on GitHub</a>
        </div>
      )}
    </Popover>
  );
}

function Me() {
  const { staff, demo, demo_staff, switchTo, signOut } = useSession();
  const { data: team, refresh } = usePolling(api.team, 30000);
  const toast = useToast();
  const me = team?.find((p) => p.id === staff.id);
  const away = (me ?? staff).status === "away";

  async function toggle() {
    const { returned } = await api.setAvailability(away ? "available" : "away");
    refresh();
    toast(away ? "You are available" : returned ? `You are away. ${returned} unanswered went back to the queue` : "You are away");
  }

  return (
    <Popover
      label={`${staff.name}, ${away ? "away" : "available"}`}
      className="flex h-8 items-center gap-2 rounded-md px-1.5 hover:bg-white/10"
      button={
        <>
          <span className="relative flex h-6 w-6 items-center justify-center rounded-full bg-[#2f5a43] text-xs font-semibold">
            {initials(staff.name)}
            <span className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full border-2 border-forest ${away ? "bg-[#c4ccc6]" : "bg-[#6fce93]"}`} />
          </span>
          <span className="hidden sm:inline">{firstName(staff.name)}</span>
          <ChevronDown size={14} />
        </>
      }
    >
      {(close) => (
        <>
          <MenuItem onClick={() => (toggle(), close())}>{away ? "Set as available" : "Set as away"}</MenuItem>
          {demo && (
            <div role="group" aria-label="Work as" className="mt-1 border-t border-line pt-1">
              {demo_staff.map((p) => (
                <MenuItem key={p.id} checked={p.id === staff.id} onClick={() => switchTo(p.id)}>
                  <span>
                    {p.name} {p.role === "lead" && <span className="font-normal text-muted">lead</span>}
                  </span>
                  {p.id === staff.id && <Check size={14} />}
                </MenuItem>
              ))}
            </div>
          )}
          {!demo && <MenuItem onClick={signOut}>Sign out</MenuItem>}
        </>
      )}
    </Popover>
  );
}
