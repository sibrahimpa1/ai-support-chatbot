import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, type AuditEntry, type Limits, type Person } from "../api";
import { clock, TOPICS } from "../format";
import { demo } from "../runtime";
import { useSession } from "../session";
import { Dialog, Empty, Failed, Loading, Tabs, usePolling, useToast } from "../ui";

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
    <div className="mx-auto max-w-4xl px-4 py-6">
      <h1 className="mb-3 text-xl font-semibold">Settings</h1>
      <Tabs label="Settings" value={current} onChange={(t) => navigate(`/dashboard/settings/${t}`)} items={items} />
      <div className="pt-5">
        {current === "team" && <Team lead={lead} />}
        {current === "limits" && <LimitsForm lead={lead} />}
        {current === "assistant" && <Assistant />}
        {current === "activity" && <Activity />}
      </div>
    </div>
  );
}

function Team({ lead }: { lead: boolean }) {
  const { data, error, refresh } = usePolling(api.team, 10000);
  const [editing, setEditing] = useState<Person | null>(null);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  if (!data) return <Loading />;
  return (
    <div className="panel overflow-x-auto">
      <table className="w-full min-w-[600px]">
        <thead>
          <tr>
            <th className="th">Person</th>
            <th className="th">Skills</th>
            <th className="th">Load</th>
            <th className="th">Status</th>
            {lead && <th className="th"><span className="sr-only">Edit</span></th>}
          </tr>
        </thead>
        <tbody>
          {data.map((p) => (
            <tr key={p.id}>
              <td className="td"><span className="font-medium">{p.name}</span>{p.role === "lead" && <span className="text-muted"> lead</span>}</td>
              <td className="td whitespace-normal text-muted">{p.skills.map((s) => TOPICS[s] ?? s).join(", ")}</td>
              <td className="td whitespace-nowrap">{p.load} of {p.capacity}</td>
              <td className={`td ${p.status === "away" ? "text-muted" : ""}`}>{p.status === "away" ? "Away" : "Available"}</td>
              {lead && <td className="td py-1.5 text-right"><button className="btn" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}>Edit</button></td>}
            </tr>
          ))}
        </tbody>
      </table>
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
        <label className="block font-medium">
          Tickets at once
          <input type="number" min={1} max={30} required className="field mt-1 block w-24 tabular-nums" value={capacity} onChange={(e) => setCapacity(e.target.valueAsNumber)} />
        </label>
        <fieldset>
          <legend className="mb-1 font-medium">Skills</legend>
          <div className="grid grid-cols-2">
            {Object.entries(TOPICS).filter(([k]) => !["greeting", "thanks"].includes(k)).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 py-1">
                <input type="checkbox" className="h-4 w-4 accent-pine" checked={skills.includes(key)} onChange={() => setSkills((s) => (s.includes(key) ? s.filter((x) => x !== key) : [...s, key]))} />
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
      className="panel max-w-xl divide-y divide-line"
      onSubmit={(e) => {
        e.preventDefault();
        put(draft, saved);
      }}
    >
      {FIELDS.map(({ key, label, unit }) => (
        <label key={key} className="flex items-center justify-between gap-4 px-4 py-2.5">
          <span>{label}</span>
          <span className="flex items-center gap-2 text-muted">
            {unit === "$" && "$"}
            <input
              type="number"
              min={0}
              required
              disabled={!lead}
              className="field w-24 text-right text-ink tabular-nums disabled:bg-ground"
              value={Number.isFinite(draft[key]) ? (unit === "$" ? draft[key] / 100 : draft[key]) : ""}
              onChange={(e) => setDraft({ ...draft, [key]: Math.round(e.target.valueAsNumber * (unit === "$" ? 100 : 1)) })}
            />
            <span className="w-8">{unit !== "$" && unit}</span>
          </span>
        </label>
      ))}
      <div className="flex items-center justify-end gap-2 px-4 py-3">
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
    <div className="max-w-xl space-y-6">
      <dl className="panel divide-y divide-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 px-4 py-2.5"><dt>{k}</dt><dd className="text-right text-muted">{v}</dd></div>
        ))}
      </dl>
      <div>
        <h2 className="mb-2 text-base font-semibold">Add the chat to a website</h2>
        <pre className="panel overflow-x-auto p-3 text-sm"><code>{`<script src="${demo ? "https://YOUR-HOST" : location.origin}/embed.js" defer></script>`}</code></pre>
      </div>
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
    <>
      <ul className="panel divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-2.5">
            <span className="min-w-0">
              <span className="font-medium">{r.actor === "policy" ? "Policy" : r.actor === "customer" ? "Customer" : r.actor}</span> {VERBS[r.action] ?? r.action} {r.subject}
              {r.detail && <span className="block break-words text-muted">{r.detail.replace(/_/g, " ")}</span>}
            </span>
            <time className="text-muted tabular-nums" dateTime={r.at}>{clock(r.at)}</time>
          </li>
        ))}
      </ul>
      {more && <button className="btn mt-3" onClick={() => load(rows.at(-1)!.id)}>Show more</button>}
    </>
  );
}
