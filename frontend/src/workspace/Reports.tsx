import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, type ModelQuality, type Report } from "../api";
import { day, duration, money, percent, topic } from "../format";
import { Empty, Failed, Loading, Tabs, usePolling } from "../ui";

export default function Reports() {
  const { tab = "team" } = useParams();
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-5xl px-4 py-6">
      <h1 className="mb-3 text-xl font-semibold">Reports</h1>
      <Tabs
        label="Reports"
        value={tab === "answers" ? "answers" : "team"}
        onChange={(t) => navigate(t === "team" ? "/dashboard/reports" : `/dashboard/reports/${t}`)}
        items={[{ id: "team", label: "Support" }, { id: "answers", label: "Answer quality" }]}
      />
      {tab === "answers" ? <Answers /> : <Support />}
    </div>
  );
}

function Support() {
  const [days, setDays] = useState(14);
  const { data, error, refresh } = usePolling(() => api.report(days), 60000, [days]);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  if (!data.now.chats) return <Empty>No chats in this period</Empty>;
  const { now, before } = data;
  return (
    <div className="space-y-8 pt-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <dl className="flex flex-wrap gap-x-10 gap-y-3">
          <Figure label="Chats" value={String(now.chats)} change={before.chats ? (now.chats - before.chats) / before.chats : null} neutral />
          <Figure label="Solved by Fern" value={percent(now.solved_by_bot)} change={diff(now.solved_by_bot, before.solved_by_bot)} />
          <Figure label="First reply" value={now.first_reply == null ? "–" : duration(now.first_reply)} />
          <Figure label="Replied on time" value={percent(now.on_time)} change={diff(now.on_time, before.on_time)} />
          <Figure label="Helpful" value={percent(now.helpful)} change={diff(now.helpful, before.helpful)} />
          {data.refunds.total > 0 && <Figure label="Refunded" value={money(data.refunds.total)} />}
        </dl>
        <select aria-label="Period" className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
        </select>
      </div>

      <Volume daily={data.daily} />

      <section>
        <h2 className="mb-2 text-base font-semibold">Topics</h2>
        <div className="panel overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr>
                <th className="th">Topic</th>
                <th className="th text-right">Chats</th>
                <th className="th w-56">Solved by Fern</th>
                <th className="th text-right">First reply</th>
                <th className="th text-right">On time</th>
                <th className="th text-right">Helpful</th>
              </tr>
            </thead>
            <tbody>
              {data.topics.map((t) => (
                <tr key={t.topic}>
                  <td className="td font-medium">{topic(t.topic)}</td>
                  <td className="td text-right">{t.chats}</td>
                  <td className="td">
                    <span className="flex items-center gap-2">
                      <span className="h-1.5 flex-1 rounded-full bg-line">
                        <span className="block h-full rounded-full bg-pine" style={{ width: percent(t.solved_by_bot) }} />
                      </span>
                      <span className="w-10 text-right">{percent(t.solved_by_bot)}</span>
                    </span>
                  </td>
                  <td className="td text-right">{t.first_reply == null ? "–" : duration(t.first_reply)}</td>
                  <td className="td text-right">{percent(t.on_time)}</td>
                  <td className="td text-right">{percent(t.helpful)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-base font-semibold">Team</h2>
        <div className="panel overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr>
                <th className="th">Person</th>
                <th className="th text-right">Tickets</th>
                <th className="th text-right">First reply</th>
                <th className="th text-right">On time</th>
              </tr>
            </thead>
            <tbody>
              {data.team.map((p) => (
                <tr key={p.name}>
                  <td className="td font-medium">{p.name}</td>
                  <td className="td text-right">{p.tickets}</td>
                  <td className="td text-right">{duration(p.first_reply)}</td>
                  <td className="td text-right">{percent(p.on_time)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);

function Figure({ label, value, change, neutral }: { label: string; value: string; change?: number | null; neutral?: boolean }) {
  const points = change == null ? 0 : Math.round(change * 100);
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {value}
        {points !== 0 && (
          <span title="Compared with the period before" className={`ml-1.5 text-xs font-medium ${neutral ? "text-muted" : points > 0 ? "text-good" : "text-late"}`}>
            {points > 0 ? "+" : "−"}{Math.abs(points)}{neutral ? "%" : " pt"}
          </span>
        )}
      </dd>
    </div>
  );
}

function Volume({ daily }: { daily: Report["daily"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...daily.map((d) => d.bot + d.team), 1);
  const shown = hover == null ? null : daily[hover];
  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="mr-auto text-base font-semibold">Chats per day</span>
        {shown ? (
          <span className="tabular-nums">{day(shown.date + "T12:00:00")}: {shown.bot} by Fern, {shown.team} by the team</span>
        ) : (
          <>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-pine" />Fern</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#c98a2b]" />Team</span>
          </>
        )}
      </figcaption>
      <div className="panel flex h-44 items-end gap-1 p-3 pb-7" onMouseLeave={() => setHover(null)}>
        {daily.map((d, i) => (
          <div
            key={d.date}
            tabIndex={0}
            role="img"
            aria-label={`${day(d.date + "T12:00:00")}: ${d.bot} by Fern, ${d.team} by the team`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
            className={`relative flex h-full flex-1 flex-col justify-end gap-0.5 ${hover != null && hover !== i ? "opacity-50" : ""}`}
          >
            <span className="mx-auto w-full max-w-7 rounded-t-sm bg-[#c98a2b]" style={{ height: `${(d.team / max) * 100}%` }} />
            <span className="mx-auto w-full max-w-7 bg-pine" style={{ height: `${(d.bot / max) * 100}%` }} />
            {(i % Math.ceil(daily.length / 7) === 0) && (
              <span className="absolute top-full left-1/2 mt-1 -translate-x-1/2 text-xs whitespace-nowrap text-muted">{day(d.date + "T12:00:00")}</span>
            )}
          </div>
        ))}
      </div>
    </figure>
  );
}

function Answers() {
  const { data, error, refresh } = usePolling(api.modelQuality, 600000);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  const row = (name: string, values: number[]) => (
    <tr key={name}>
      <td className="td">{name}</td>
      {values.map((v, i) => <td key={i} className="td text-right">{(v * 100).toFixed(1)}%</td>)}
    </tr>
  );
  const table = (title: string, heads: string[], rows: [string, number[]][]) => (
    <section>
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      <div className="panel overflow-x-auto">
        <table className="w-full">
          <thead><tr>{heads.map((h, i) => <th key={h} className={`th ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
          <tbody>{rows.map(([name, values]) => row(name, values))}</tbody>
        </table>
      </div>
    </section>
  );
  const e = Object.entries as <T>(o: Record<string, T>) => [string, T][];
  return (
    <div className="space-y-8 pt-4">
      <p className="text-muted">Measured on {data.n_cases} labelled messages the models never saw</p>
      {table("Handing over to a person", ["Pipeline", "Precision", "Recall", "Solved alone"],
        e(data.escalation).map(([n, m]) => [n, [m.escalation_precision, m.escalation_recall, m.self_service_rate]]))}
      {table("Understanding the question", ["Method", "Accuracy", "Macro F1"],
        e(data.intents).map(([n, m]) => [n, [m.accuracy, m.macro_f1]]))}
      {table("Finding the article", ["Method", "First result", "Top 3"],
        e(data.retrieval).map(([n, m]) => [n, [m.recall_at_1, m.recall_at_3]]))}
      <Mistakes errors={data.intent_errors} />
    </div>
  );
}

function Mistakes({ errors }: { errors: ModelQuality["intent_errors"] }) {
  return (
    <section>
      <h2 className="mb-2 text-base font-semibold">Misread messages</h2>
      <div className="panel overflow-x-auto">
        <table className="w-full min-w-[480px]">
          <thead><tr><th className="th">Message</th><th className="th">Should be</th><th className="th">Read as</th></tr></thead>
          <tbody>
            {errors.map(([text, gold, predicted]) => (
              <tr key={text}><td className="td min-w-60 whitespace-normal">{text}</td><td className="td">{topic(gold)}</td><td className="td">{topic(predicted)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
