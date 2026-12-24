import { Bot, CodeXml, History, Pencil, SlidersHorizontal } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, type AuditEntry, type Limits, type Person } from "../api";
import { clock, TOPICS } from "../format";
import { demo } from "../runtime";
import { useSession } from "../session";
import { Avatar, Bar, CardHead, Dialog, Empty, Failed, Loading, Page, Tabs, usePolling, useToast } from "../ui";

type Tab = "team" | "limits" | "activity" | "assistant";

export default function Settings() {
  const { tab = "team" } = useParams();
  const navigate = useNavigate();
  const { staff } = useSession();
  const lead = staff.role === "lead";
  const items: { id: Tab; label: string }[] = [
    { id: "team", label: "Team" },
    { id: "limits", label: "Refund limits" },
    { id: "assistant", label: "Assistant" },
    ...(lead ? [{ id: "activity" as const, label: "Activity" }] : []),
  ];
  const current = items.find((i) => i.id === tab)?.id ?? "team";
  return (
    <Page title="Settings" actions={<Tabs label="Settings" value={current} onChange={(t) => navigate(`/dashboard/settings/${t}`)} items={items} />}>
      {current === "team" && <Team lead={lead} />}
      {current === "limits" && <LimitsForm lead={lead} />}
      {current === "assistant" && <Assistant />}
      {current === "activity" && <Activity />}
    </Page>
  );
}

function Team({ lead }: { lead: boolean }) {
  const { data, error, refresh } = usePolling(api.team, 10000);
  const [editing, setEditing] = useState<Person | null>(null);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  return (
    <div className="grid gap-5 md:grid-cols-2">
      {data.map((p) => (
        <section key={p.id} className="card p-6" aria-label={p.name}>
          <div className="flex items-center gap-3">
            <Avatar name={p.name} look="agent" size="lg" />
            <div className="mr-auto min-w-0">
              <h2 className="truncate">{p.name}</h2>
              <p className="text-muted">{p.role === "lead" ? "Team lead" : "Agent"}</p>
            </div>
            <span className={`badge ${p.status === "away" ? "" : "badge-good"}`}>{p.status === "away" ? "Away" : "Available"}</span>
            {lead && <button className="btn btn-sm btn-icon" aria-label={`Edit ${p.name}`} title="Edit" onClick={() => setEditing(p)}><Pencil size={15} /></button>}
          </div>
          <div className="mt-5 flex items-center gap-3 text-xs text-muted tabular-nums"><Bar share={p.load / p.capacity} className={p.load >= p.capacity ? "bg-[#e0912b]" : "fresh"} /> {p.load} of {p.capacity}</div>
          <ul className="mt-4 flex flex-wrap gap-1.5">
            {p.skills.map((s) => <li key={s} className="badge badge-accent">{TOPICS[s] ?? s}</li>)}
          </ul>
        </section>
      ))}
      {editing && <EditPerson person={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), refresh())} />}
    </div>
  );
}

function EditPerson({ person, onClose, onSaved }: { person: Person; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [skills, setSkills] = useState(person.skills);
  const [capacity, setCapacity] = useState(person.capacity);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await api.updatePerson(person.id, { skills, capacity });
      onSaved();
    } catch (err) {
      toast((err as Error).message, { bad: true });
    }
  }
  return (
    <Dialog title={person.name} onClose={onClose}>
      <form onSubmit={save} className="space-y-4">
        <label className="label">
          Tickets at once
          <input type="number" min={1} max={30} required className="field max-w-28 tabular-nums" value={capacity} onChange={(e) => setCapacity(e.target.valueAsNumber)} />
        </label>
        <fieldset>
          <legend className="mb-1.5 font-medium">Skills</legend>
          <div className="grid grid-cols-2 gap-2">
            {Object.entries(TOPICS).filter(([k]) => !["greeting", "thanks"].includes(k)).map(([key, label]) => (
              <label key={key} className="flex min-h-10 items-center gap-2.5 rounded-xl border border-line px-3 has-checked:border-accent/40 has-checked:bg-soft">
                <input type="checkbox" checked={skills.includes(key)} onChange={() => setSkills((s) => (s.includes(key) ? s.filter((x) => x !== key) : [...s, key]))} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button className="btn btn-primary">Save</button>
        </div>
      </form>
    </Dialog>
  );
}

const FIELDS: { key: keyof Limits; label: string; unit: "$" | "min" | "days" }[] = [
  { key: "auto_refund", label: "Automatic refund, one request", unit: "$" },
  { key: "auto_refund_30d", label: "Automatic refunds, one customer in 30 days", unit: "$" },
  { key: "agent_refund", label: "Agent can approve up to", unit: "$" },
  { key: "change_window_minutes", label: "Cancel or change address within", unit: "min" },
  { key: "claim_days", label: "Report a problem within", unit: "days" },
  { key: "claim_days_rewards", label: "Same, for Rewards members", unit: "days" },
];

function LimitsForm({ lead }: { lead: boolean }) {
  const toast = useToast();
  const [saved, setSaved] = useState<Limits | null>(null);
  const [draft, setDraft] = useState<Limits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setError(null);
    api.limits().then((l) => (setSaved(l), setDraft(l)), (e: Error) => setError(e.message));
  };
  useEffect(load, []);
  if (error) return <Failed error={error} retry={load} />;
  if (!saved || !draft) return <Loading />;

  async function put(next: Limits, undo?: Limits) {
    try {
      const now = await api.setLimits(next);
      setSaved(now);
      setDraft(now);
      toast("Limits saved", undo && { undo: () => put(undo) });
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
  }
  const changed = JSON.stringify(saved) !== JSON.stringify(draft);
  const valid = Object.values(draft).every((v) => Number.isFinite(v) && v >= 0);
  return (
    <form
      className="card rows max-w-2xl"
      onSubmit={(e) => {
        e.preventDefault();
        put(draft, saved);
      }}
    >
      <CardHead icon={SlidersHorizontal} title="What runs without a person" />
      {FIELDS.map(({ key, label, unit }) => (
        <label key={key} className="flex items-center justify-between gap-4 px-6 py-3.5">
          <span className="font-medium">{label}</span>
          <span className="flex items-center gap-2 text-muted">
            {unit === "$" && "$"}
            <input
              type="number"
              min={0}
              step={unit === "$" ? 0.01 : 1}
              required
              disabled={!lead}
              className="field w-24 text-right text-ink tabular-nums"
              value={Number.isFinite(draft[key]) ? (unit === "$" ? draft[key] / 100 : draft[key]) : ""}
              onChange={(e) => setDraft({ ...draft, [key]: Math.round(e.target.valueAsNumber * (unit === "$" ? 100 : 1)) })}
            />
            <span className="w-8">{unit !== "$" && unit}</span>
          </span>
        </label>
      ))}
      <div className="flex items-center justify-end gap-2 px-6 py-4">
        {lead ? (
          <>
            {changed && <button type="button" className="btn btn-quiet" onClick={() => setDraft(saved)}>Discard</button>}
            <button className="btn btn-primary" disabled={!changed || !valid}>Save</button>
          </>
        ) : (
          <span className="text-muted">Only a team lead can change these</span>
        )}
      </div>
    </form>
  );
}

function Assistant() {
  const { data, error, refresh } = usePolling(api.health, 60000);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  const live = data.provider === "anthropic";
  const rows = [
    ["Answers written by", live ? `Claude (${data.model})` : "Offline mode, quotes from articles"],
    ["Articles", String(data.knowledge_base_chunks)],
    ["Question reading", data.nlu === "rules" ? "Keyword rules" : "Trained classifier"],
    ["Article search", data.retrieval === "embeddings" ? "By meaning" : "By keywords"],
  ];
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <section className="card">
        <CardHead icon={Bot} title="Fern" />
        <dl className="rows">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 px-6 py-4"><dt className="text-muted">{k}</dt><dd className="text-right font-medium">{v}</dd></div>
          ))}
        </dl>
      </section>
      <section className="card">
        <CardHead icon={CodeXml} title="Add the chat to a website" />
        <div className="p-6">
          <pre className="overflow-x-auto rounded-2xl bg-[#0b2415] p-4 text-[13px] text-[#c9f7d8]"><code>{`<script src="${demo ? "https://YOUR-HOST" : location.origin}/embed.js" defer></script>`}</code></pre>
        </div>
      </section>
    </div>
  );
}

const VERBS: Record<string, string> = {
  "ticket.updated": "updated ticket",
  "ticket.assigned": "assigned ticket",
  "ticket.taken": "took over ticket",
  "action.executed": "completed",
  "action.requested": "requested",
  "action.declined": "declined",
  "action.reversed": "undid",
  "identity.verified": "verified their identity for",
  "limits.updated": "changed",
  "staff.status": "set status of",
  "staff.updated": "edited",
  "article.published": "published",
  "article.restored": "restored",
  "article.removed": "removed",
  "promise.kept": "kept the promise on",
  "promise.reopened": "reopened the promise on",
  "gap.dismissed": "dismissed gap",
  "incident.opened": "opened incident",
  "incident.edited": "changed the reply for",
  "incident.dismissed": "dismissed incident",
  "incident.resolved": "resolved incident",
};

function Activity() {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = (before?: number) => {
    setError(null);
    api.audit(before).then(
      (next) => {
        setRows((all) => (before ? [...(all ?? []), ...next] : next));
        setMore(next.length === 50);
      },
      (e: Error) => setError(e.message),
    );
  };
  useEffect(() => load(), []);
  if (error) return <Failed error={error} retry={() => load()} />;
  if (!rows) return <Loading />;
  if (!rows.length) return <Empty>No activity yet</Empty>;
  return (
    <section className="card">
      <CardHead icon={History} title="Activity" />
      <ul className="rows">
        {rows.map((r) => {
          const who = r.actor === "policy" ? "Policy" : r.actor === "customer" ? "Customer" : r.actor;
          return (
            <li key={r.id} className="flex items-center gap-3 px-6 py-3.5">
              <Avatar name={who} look={r.actor === "policy" ? "bot" : "agent"} />
              <span className="mr-auto min-w-0">
                <span className="font-semibold">{who}</span> {VERBS[r.action] ?? r.action} {r.subject}
                {r.detail && <span className="block break-words text-muted">{r.detail.replace(/_/g, " ")}</span>}
              </span>
              <time className="shrink-0 text-xs text-muted tabular-nums" dateTime={r.at}>{clock(r.at)}</time>
            </li>
          );
        })}
      </ul>
      {more && <div className="border-t border-line p-4 text-center"><button className="btn" onClick={() => load(rows.at(-1)!.id)}>Show more</button></div>}
    </section>
  );
}
