import { ArrowRight, CalendarClock, ChartArea, CircleCheck, Clock, CreditCard, ListChecks, MessageCircleQuestion, Users, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { api, type Gap, type Incident, type Report, type Ticket } from "../api";
import { ago, dueLabel, duration, firstName, percent, topic } from "../format";
import { useSession } from "../session";
import { Avatar, Bar, CardHead, Empty, Failed, Loading, Page, usePolling } from "../ui";
import { diff, Kpi, Legend, Spark, Volume } from "./Chart";

const DAYS = 14;

export default function Overview() {
  const { staff } = useSession();
  const { data: report, error, refresh } = usePolling(() => api.report(DAYS), 60000);
  const { data: tickets } = usePolling(() => api.tickets("active"), 8000);
  const { data: incidents } = usePolling(api.incidents, 15000);
  const { data: gaps } = usePolling(api.gaps, 60000);
  const { data: team } = usePolling(api.team, 15000);

  if (error && !report) return <Failed error={error} retry={refresh} />;
  const late = tickets?.filter((t) => t.sla.breached).length ?? 0;
  return (
    <Page
      title={`Hi ${firstName(staff.name)}`}
      sub={tickets && `${tickets.length} open${late ? `, ${late} late` : ", all on time"}`}
      actions={<Link to="/dashboard/inbox" className="btn btn-primary">Open inbox <ArrowRight size={16} aria-hidden="true" /></Link>}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="card" aria-label="Chats per day">
          <CardHead icon={ChartArea} title="Chats, last 14 days"><span className="ml-auto"><Legend /></span></CardHead>
          <div className="p-6">{report ? <Volume daily={report.daily} /> : <Loading />}</div>
        </section>
        {tickets && incidents ? <Next incident={incidents.find((i) => i.status !== "resolved")} tickets={tickets} me={staff.id} /> : <div className="card"><Loading /></div>}
      </div>
      {report && <Figures report={report} />}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <NeedsYou tickets={tickets} gaps={gaps} />
        <section className="card self-start">
          <CardHead icon={Users} title="Team" />
          {!team ? <Loading /> : (
            <ul className="rows">
              {team.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-6 py-3.5">
                  <Avatar name={p.name} look="agent" />
                  <div className="min-w-0 flex-1">
                    <p className="flex justify-between gap-2"><span className="truncate font-medium">{p.name}</span><span className="text-xs text-muted tabular-nums">{p.status === "away" ? "Away" : `${p.load} of ${p.capacity}`}</span></p>
                    <div className="mt-1.5 flex"><Bar share={p.load / p.capacity} className={p.load >= p.capacity ? "bg-[#e0912b]" : "fresh"} /></div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Page>
  );
}

/** The one thing to do first: a spike of chats, or the reply due soonest. */
function Next({ incident, tickets, me }: { incident?: Incident; tickets: Ticket[]; me: number }) {
  if (incident) {
    return (
      <Hero label={incident.status === "suggested" ? "New spike" : "Active incident"} title={incident.title} to="/dashboard/incidents" action={incident.status === "suggested" ? "Answer them together" : "Open incident"}>
        <p className="mt-5 text-[40px] leading-none font-semibold tracking-tight tabular-nums">{incident.chats.length}</p>
        <p className="mt-1">chats about one problem</p>
        <div className="mt-4 flex -space-x-1" aria-hidden="true">
          {incident.chats.slice(0, 6).map((c) => (
            <span key={c.id} className="grid h-9 w-9 place-items-center rounded-full border-2 border-accent bg-white text-xs font-semibold text-accent-ink">{c.customer_name.split(" ").map((w) => w[0]).join("").slice(0, 2)}</span>
          ))}
        </div>
      </Hero>
    );
  }
  const next = tickets.find((t) => t.assignee_id === me) ?? tickets[0];
  if (!next) return <Hero label="All caught up" title="Nobody is waiting for a reply" to="/dashboard/reports" action="See reports" />;
  return (
    <Hero label={next.sla.phase === "promise" ? `Promised ${next.promise!.label}` : dueLabel(next.sla).text || "Next up"} title={next.customer_name} to={`/dashboard/inbox/${next.id}`} action="Open chat">
      <p className="mt-3 line-clamp-4 text-base">{next.sla.phase === "promise" ? next.promise!.text : next.last_customer_message}</p>
    </Hero>
  );
}

function Hero({ label, title, to, action, children }: { label: string; title: string; to: string; action: string; children?: React.ReactNode }) {
  return (
    <section className="hero flex flex-col p-6 max-lg:order-first">
      <span className="badge badge-white self-start">{label}</span>
      <h2 className="mt-3 text-xl leading-snug first-letter:uppercase">{title}</h2>
      {children}
      <Link to={to} className="btn btn-white mt-6 self-start lg:mt-auto">{action} <ArrowRight size={16} aria-hidden="true" /></Link>
    </section>
  );
}

function Figures({ report: { now, before, daily } }: { report: Report }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
      <Kpi label="Chats" value={String(now.chats)} change={before.chats ? (now.chats - before.chats) / before.chats : null} unit="%" good="none"><Spark values={daily.map((d) => d.bot + d.team)} /></Kpi>
      <Kpi label="Solved by Fern" value={percent(now.solved_by_bot)} change={diff(now.solved_by_bot, before.solved_by_bot)}><Spark values={daily.map((d) => (d.bot + d.team ? d.bot / (d.bot + d.team) : 0))} /></Kpi>
      <Kpi label="First reply" value={now.first_reply == null ? "–" : duration(now.first_reply)}>
        <div className="flex h-9 items-end"><span className="flex w-full items-center gap-2 text-xs text-muted tabular-nums"><Bar share={now.on_time ?? 0} /> {percent(now.on_time)} on time</span></div>
      </Kpi>
      <Kpi label="Found it helpful" value={percent(now.helpful)} change={diff(now.helpful, before.helpful)}>
        <div className="flex h-9 items-end"><span className="flex w-full items-center gap-2 text-xs text-muted tabular-nums"><Bar share={now.helpful ?? 0} /> {now.ratings} ratings</span></div>
      </Kpi>
    </div>
  );
}

function NeedsYou({ tickets, gaps }: { tickets: Ticket[] | null; gaps: Gap[] | null }) {
  if (!tickets) return <section className="card"><Loading /></section>;
  const approvals = tickets.filter((t) => t.approvals > 0);
  const waiting = tickets.filter((t) => t.sla.phase !== "resolve" && !approvals.includes(t) && !t.incident).slice(0, 4);
  const items: { key: string; icon: LucideIcon; title: string; text: string; badge: [string, string]; to: string; action: string }[] = [
    ...approvals.map((t) => ({ key: `a${t.id}`, icon: CreditCard, title: t.customer_name, text: t.last_customer_message ?? "", badge: ["Needs approval", "badge-warn"] as [string, string], to: `/dashboard/inbox/${t.id}`, action: "Decide" })),
    ...waiting.map((t) => {
      const due = dueLabel(t.sla);
      const promise = t.sla.phase === "promise" ? t.promise : null;
      return { key: `t${t.id}`, icon: promise ? CalendarClock : Clock, title: t.customer_name, text: promise?.text ?? t.last_customer_message ?? "", badge: [promise ? (promise.late ? `Promise ${due.text}` : `Promised ${promise.label}`) : due.tone === "calm" ? `Due in ${due.text}` : due.text, { late: "badge-bad", soon: "badge-warn", calm: "" }[due.tone]] as [string, string], to: `/dashboard/inbox/${t.id}`, action: "Reply" };
    }),
    ...(gaps ?? []).slice(0, 2).map((g) => ({ key: g.key, icon: MessageCircleQuestion, title: g.question, text: `${topic(g.topic)}, last asked ${ago(g.last_at)} ago`, badge: [`${g.unsolved} unsolved`, "badge-accent"] as [string, string], to: "/dashboard/knowledge", action: g.article ? "Edit" : "Write" })),
  ];
  return (
    <section className="card self-start">
      <CardHead icon={ListChecks} title="Needs a person"><span className="badge">{items.length}</span></CardHead>
      {items.length === 0 ? <Empty icon={CircleCheck}>Nobody is waiting</Empty> : (
        <ul className="rows">
          {items.map(({ icon: Icon, ...i }) => (
            <li key={i.key} className="flex items-center gap-4 px-6 py-3.5">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-soft text-accent-ink max-sm:hidden"><Icon size={18} aria-hidden="true" /></span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="font-semibold">{i.title}</span><span className={`badge ${i.badge[1]}`}>{i.badge[0]}</span></p>
                <p className="truncate text-muted">{i.text}</p>
              </div>
              <Link to={i.to} className="btn btn-sm" aria-label={`${i.action}: ${i.title}`}>{i.action}</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
