import { useId, useState } from "react";
import { day } from "../format";

const W = 720, H = 220;
const noon = (date: string) => day(`${date}T12:00:00`);

/** A smooth line through the points that never overshoots them. */
function curve(points: [number, number][]): string {
  return points.map(([x, y], i) => {
    if (!i) return `M${x},${y}`;
    const [px, py] = points[i - 1];
    const mid = (px + x) / 2;
    return `C${mid},${py} ${mid},${y} ${x},${y}`;
  }).join("");
}

/** Chats per day: the ones Fern solved, with the team's share on top. */
export function Volume({ daily }: { daily: { date: string; bot: number; team: number }[] }) {
  const id = useId();
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(4, Math.ceil(Math.max(...daily.map((d) => d.bot + d.team)) / 4) * 4);
  const x = (i: number) => (daily.length > 1 ? (i / (daily.length - 1)) * W : W / 2);
  const y = (v: number) => H - (v / top) * (H - 8);
  const all = daily.map((d, i): [number, number] => [x(i), y(d.bot + d.team)]);
  const bot = daily.map((d, i): [number, number] => [x(i), y(d.bot)]);
  const area = (line: [number, number][]) => `${curve(line)}L${W},${H}L0,${H}Z`;
  const shown = at === null ? null : daily[at];
  const move = (step: number) => setAt((i) => Math.min(daily.length - 1, Math.max(0, (i ?? daily.length - 1) + step)));
  return (
    <div className="flex gap-3">
      <div className="flex h-56 flex-col justify-between text-right text-xs text-muted tabular-nums" aria-hidden="true">
        {[1, 0.5, 0].map((f) => <span key={f} className="-my-2">{top * f}</span>)}
      </div>
      <div className="min-w-0 flex-1">
        <div
          tabIndex={0}
          role="img"
          aria-label={shown ? `${noon(shown.date)}: ${shown.bot} solved by Fern, ${shown.team} by the team` : `Chats per day, ${daily.reduce((a, d) => a + d.bot + d.team, 0)} in total. Use the arrow keys to read each day`}
          className="relative h-56 rounded-lg"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setAt(Math.round(((e.clientX - box.left) / box.width) * (daily.length - 1)));
          }}
          onPointerLeave={() => setAt(null)}
          onBlur={() => setAt(null)}
          onKeyDown={(e) => {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (step) (e.preventDefault(), move(step));
          }}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
            <defs>
              <linearGradient id={`${id}a`} x2="0" y2="1"><stop stopColor="#4ade80" stopOpacity="0.3" /><stop offset="1" stopColor="#4ade80" stopOpacity="0.04" /></linearGradient>
              <linearGradient id={`${id}b`} x2="0" y2="1"><stop stopColor="#15803d" stopOpacity="0.42" /><stop offset="1" stopColor="#15803d" stopOpacity="0.03" /></linearGradient>
            </defs>
            {[0, 0.5, 1].map((f) => <line key={f} x2={W} y1={y(top * f)} y2={y(top * f)} stroke="#e2eae3" vectorEffect="non-scaling-stroke" />)}
            <path d={area(all)} fill={`url(#${id}a)`} />
            <path d={curve(all)} fill="none" stroke="#4ade80" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            <path d={area(bot)} fill={`url(#${id}b)`} />
            <path d={curve(bot)} fill="none" stroke="#15803d" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
          </svg>
          {shown && at !== null && (
            <>
              <span className="absolute inset-y-0 w-px bg-ink/25" style={{ left: `${(x(at) / W) * 100}%` }} />
              {[all, bot].map((line, i) => (
                <span key={i} className={`absolute h-3 w-3 -translate-1/2 rounded-full border-2 border-white shadow ${i ? "bg-accent" : "bg-accent-fresh"}`} style={{ left: `${(line[at][0] / W) * 100}%`, top: `${(line[at][1] / H) * 100}%` }} />
              ))}
              <div
                className="pointer-events-none absolute -top-2 z-10 rounded-xl bg-ink px-3 py-2 text-xs whitespace-nowrap text-white tabular-nums"
                style={{ left: `${(x(at) / W) * 100}%`, translate: at > daily.length / 2 ? "calc(-100% - 12px) 0" : "12px 0" }}
              >
                <p className="font-semibold">{noon(shown.date)}</p>
                <p className="mt-1 flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#2fae5c]" />Fern {shown.bot}</p>
                <p className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent-fresh" />Team {shown.team}</p>
              </div>
            </>
          )}
        </div>
        <div className="relative mt-3 h-4 text-xs whitespace-nowrap text-muted" aria-hidden="true">
          {daily.map((d, i) => i % Math.ceil(daily.length / 5) === 0 && (
            <span key={d.date} className={`absolute ${i ? "-translate-x-1/2" : ""}`} style={{ left: `${(x(i) / W) * 100}%` }}>{noon(d.date)}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Legend() {
  return (
    <div className="flex gap-4 text-xs text-muted">
      <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent" />Solved by Fern</span>
      <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-accent-fresh" />Went to the team</span>
    </div>
  );
}

export function Spark({ values }: { values: number[] }) {
  const id = useId();
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const points = values.map((v, i): [number, number] => [(i / Math.max(values.length - 1, 1)) * 100, 28 - ((v - min) / (max - min || 1)) * 24]);
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-9 w-full" aria-hidden="true">
      <defs><linearGradient id={id} x2="0" y2="1"><stop stopColor="#22a052" stopOpacity="0.28" /><stop offset="1" stopColor="#22a052" stopOpacity="0" /></linearGradient></defs>
      <path d={`${curve(points)}L100,32L0,32Z`} fill={`url(#${id})`} />
      <path d={curve(points)} fill="none" stroke="#15803d" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A share as a ring, with the figure inside. */
export function Ring({ share, size = 64, children }: { share: number; size?: number; children?: React.ReactNode }) {
  const id = useId();
  const r = 26, round = 2 * Math.PI * r;
  return (
    <span className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg viewBox="0 0 64 64" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <defs><linearGradient id={id}><stop stopColor="#4ade80" /><stop offset="1" stopColor="#15803d" /></linearGradient></defs>
        <circle cx="32" cy="32" r={r} fill="none" stroke="#101a14" strokeOpacity="0.08" strokeWidth="7" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={`url(#${id})`} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${share * round} ${round}`} />
      </svg>
      <span className="font-semibold tabular-nums">{children}</span>
    </span>
  );
}

export function Kpi({ label, value, change, unit = "pt", good = "up", children }: {
  label: string;
  value: string;
  change?: number | null;
  unit?: string;
  good?: "up" | "none";
  children?: React.ReactNode;
}) {
  const points = change == null ? 0 : Math.round(change * 100);
  return (
    <div className="card flex flex-col p-5">
      <p className="text-[13px] text-muted">{label}</p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[28px] leading-9 font-semibold tracking-tight tabular-nums">{value}</p>
        {points !== 0 && (
          <span title="Compared with the period before" className={`badge tabular-nums ${good === "none" ? "" : points > 0 ? "badge-good" : "badge-bad"}`}>
            {points > 0 ? "+" : "−"}{Math.abs(points)}{unit === "%" ? "%" : ` ${unit}`}
          </span>
        )}
      </div>
      {children && <div className="mt-auto pt-3">{children}</div>}
    </div>
  );
}

export const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b);
