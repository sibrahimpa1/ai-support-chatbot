import { BookOpen, ChartArea, MessageCircleQuestion, Tags, TriangleAlert, Users, Waypoints, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, type ModelQuality } from "../api";
import { duration, money, percent, topic } from "../format";
import { Avatar, Bar, CardHead, Empty, Failed, Loading, Page, Tabs, usePolling } from "../ui";
import { diff, Kpi, Legend, Ring, Volume } from "./Chart";

export default function Reports() {
  const { tab = "team" } = useParams();
  const navigate = useNavigate();
  const [days, setDays] = useState(14);
  const answers = tab === "answers";
  return (
    <Page
      title="Reports"
      actions={
        <>
          {!answers && (
            <Tabs label="Period" value={String(days)} onChange={(d) => setDays(Number(d))} items={["7", "14", "30"].map((id) => ({ id, label: `${id} days` }))} />
          )}
          <Tabs
            label="Reports"
            value={answers ? "answers" : "team"}
            onChange={(t) => navigate(t === "team" ? "/dashboard/reports" : `/dashboard/reports/${t}`)}
            items={[{ id: "team", label: "Support" }, { id: "answers", label: "Answer quality" }]}
          />
        </>
      }
    >
      {answers ? <Answers /> : <Support days={days} />}
    </Page>
  );
}

function Support({ days }: { days: number }) {
  const { data, error, refresh } = usePolling(() => api.report(days), 60000, [days]);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  if (!data.now.chats) return <div className="card"><Empty>No chats in this period</Empty></div>;
  const { now, before } = data;
  return (
    <>
      <div className="grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
        <section className="hero flex flex-col p-6" aria-label="Solved by Fern">
          <span className="badge badge-white self-start">Solved by Fern</span>
          <p className="mt-4 text-[56px] leading-none font-semibold tracking-tight tabular-nums">{percent(now.solved_by_bot)}</p>
          <p className="mt-2 text-base">of {now.chats} chats, without a person</p>
          <div className="mt-6 flex h-3 overflow-hidden rounded-full bg-white/25 lg:mt-auto" aria-hidden="true"><span className="rounded-full bg-white" style={{ width: percent(now.solved_by_bot) }} /></div>
          {before.solved_by_bot != null && <p className="mt-3">{percent(before.solved_by_bot)} in the {days} days before</p>}
        </section>
        <section className="card" aria-label="Chats per day">
          <CardHead icon={ChartArea} title="Chats per day"><span className="ml-auto"><Legend /></span></CardHead>
          <div className="p-6"><Volume daily={data.daily} /></div>
        </section>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-5 max-lg:*:last:col-span-2">
        <Kpi label="First reply" value={now.first_reply == null ? "–" : duration(now.first_reply)} />
        <Kpi label="Replied on time" value={percent(now.on_time)} change={diff(now.on_time, before.on_time)} />
        <Kpi label="Found it helpful" value={percent(now.helpful)} change={diff(now.helpful, before.helpful)} />
        <Kpi label="Promises kept" value={percent(data.promises.now.kept)} change={diff(data.promises.now.kept, data.promises.before.kept)} />
        <Kpi label="Refunded" value={money(data.refunds.total)} />
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <section className="card overflow-hidden">
          <CardHead icon={Tags} title="Topics" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[660px]">
              <thead>
                <tr>
                  <th className="th">Topic</th>
                  <th className="th w-56">Solved by Fern</th>
                  <th className="th text-right">First reply</th>
                  <th className="th text-right">On time</th>
                  <th className="th text-right">Helpful</th>
                </tr>
              </thead>
              <tbody>
                {data.topics.map((t) => (
                  <tr key={t.topic}>
                    <td className="td"><span className="block font-semibold">{topic(t.topic)}</span><span className="text-xs text-muted">{t.chats} {t.chats === 1 ? "chat" : "chats"}</span></td>
                    <td className="td"><span className="flex items-center gap-3"><Bar share={t.solved_by_bot ?? 0} /><span className="w-9 text-right">{percent(t.solved_by_bot)}</span></span></td>
                    <td className="td text-right">{t.first_reply == null ? "–" : duration(t.first_reply)}</td>
                    <td className="td text-right">{percent(t.on_time)}</td>
                    <td className="td text-right">{percent(t.helpful)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <CardHead icon={Users} title="Team" />
          <ul className="rows">
            {data.team.map((p) => (
              <li key={p.name} className="flex items-center gap-3 px-6 py-4">
                <Avatar name={p.name} look="agent" />
                <div className="mr-auto min-w-0">
                  <p className="truncate font-semibold">{p.name}</p>
                  <p className="text-xs text-muted tabular-nums">{p.tickets} {p.tickets === 1 ? "ticket" : "tickets"}{p.first_reply != null && `, first reply ${duration(p.first_reply)}`}</p>
                </div>
                <span className={`badge tabular-nums ${(p.on_time ?? 0) >= 0.8 ? "badge-good" : "badge-warn"}`}>{percent(p.on_time)} on time</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

function Answers() {
  const { data, error, refresh } = usePolling(api.modelQuality, 600000);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  const table = (icon: LucideIcon, title: string, heads: string[], rows: [string, number[]][]) => (
    <section className="card overflow-hidden">
      <CardHead icon={icon} title={title} />
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead><tr>{heads.map((h, i) => <th key={h} className={`th ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.map(([name, values]) => (
              <tr key={name}>
                <td className="td min-w-44 font-medium whitespace-normal">{name}</td>
                {values.map((v, i) => <td key={i} className="td text-right">{(v * 100).toFixed(1)}%</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
  const e = Object.entries as <T>(o: Record<string, T>) => [string, T][];
  const best = (rows: [string, number][]) => rows.reduce((a, b) => (b[1] > a[1] ? b : a));
  const rings: [string, [string, number]][] = [
    ["Topics read correctly", best(e(data.intents).map(([n, m]) => [n, m.accuracy]))],
    ["Right article in the top 3", best(e(data.retrieval).map(([n, m]) => [n, m.recall_at_3]))],
    ["Handed over when needed", best(e(data.escalation).map(([n, m]) => [n, m.escalation_recall]))],
  ];
  return (
    <>
      <p className="-mt-3 text-muted">Best result on {data.n_cases} unseen messages</p>
      <section className="card grid gap-6 p-6 sm:grid-cols-3" aria-label="Best results">
        {rings.map(([label, [method, share]]) => (
          <div key={label} className="flex items-center gap-4">
            <Ring share={share} size={76}>{percent(share)}</Ring>
            <p className="font-medium">{label}<span className="block text-xs font-normal text-muted">{method}</span></p>
          </div>
        ))}
      </section>
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="grid min-w-0 content-start gap-5">
        {table(Waypoints, "Handing over to a person", ["Pipeline", "Precision", "Recall", "Solved alone"],
          e(data.escalation).map(([n, m]) => [n, [m.escalation_precision, m.escalation_recall, m.self_service_rate]]))}
        {table(BookOpen, "Finding the article", ["Method", "First result", "Top 3"],
          e(data.retrieval).map(([n, m]) => [n, [m.recall_at_1, m.recall_at_3]]))}
        </div>
        <div className="grid min-w-0 content-start gap-5">
        {table(MessageCircleQuestion, "Understanding the question", ["Method", "Accuracy", "Macro F1"],
          e(data.intents).map(([n, m]) => [n, [m.accuracy, m.macro_f1]]))}
        <Mistakes errors={data.intent_errors} />
        </div>
      </div>
    </>
  );
}

function Mistakes({ errors }: { errors: ModelQuality["intent_errors"] }) {
  return (
    <section className="card">
      <CardHead icon={TriangleAlert} title="Misread messages" />
      <ul className="rows">
        {errors.map(([text, gold, predicted]) => (
          <li key={text} className="px-6 py-4">
            <p className="font-medium">{text}</p>
            <p className="mt-1.5 flex flex-wrap gap-1.5"><span className="badge badge-good">{topic(gold)}</span><span className="badge badge-bad">Read as {topic(predicted)}</span></p>
          </li>
        ))}
      </ul>
    </section>
  );
}
