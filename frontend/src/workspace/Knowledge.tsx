import { BookOpen, Check, CircleCheck, FileSearch, History as HistoryIcon, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type Article, type ArticleBody, type ArticleVersion, type Check as CheckResult, type Gap } from "../api";
import { clock, since, topic } from "../format";
import { useSession } from "../session";
import { CardHead, Dialog, Empty, Failed, Loading, Page, SearchField, Tabs, usePolling, useToast } from "../ui";
import { Ring } from "./Chart";

interface Editing {
  body: ArticleBody;
  gap?: Gap;
  author?: string | null;
}

export default function Knowledge() {
  const { view } = useParams();
  const navigate = useNavigate();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [round, setRound] = useState(0);
  const { data: gaps, error, refresh } = usePolling(api.gaps, 30000, [round]);
  const tab = view === "articles" ? "articles" : "gaps";
  return (
    <Page
      title="Knowledge"
      sub={gaps && (gaps.length ? `${gaps.reduce((a, g) => a + g.unsolved, 0)} chats a better article would have solved` : "Every common question has an answer")}
      actions={
        <>
          <Tabs
            label="Knowledge"
            value={tab}
            onChange={(t) => navigate(`/dashboard/knowledge${t === "gaps" ? "" : "/articles"}`)}
            items={[{ id: "gaps", label: "Unanswered", count: gaps?.length }, { id: "articles", label: "Articles" }]}
          />
          <button className="btn btn-primary" onClick={() => setEditing({ body: { id: null, source: "", title: "", text: "", questions: [], version: null } })}><Plus size={16} aria-hidden="true" /> New article</button>
        </>
      }
    >
      {tab === "articles" ? (
        <Articles key={round} onEdit={setEditing} />
      ) : error && !gaps ? (
        <Failed error={error} retry={refresh} />
      ) : !gaps ? (
        <Loading />
      ) : gaps.length === 0 ? (
        <div className="card"><Empty icon={CircleCheck}>Every common question has an answer</Empty></div>
      ) : (
        <Gaps gaps={gaps} onEdit={setEditing} onChanged={refresh} />
      )}
      {editing && (
        <Editor
          {...editing}
          onClose={() => setEditing(null)}
          onPublished={() => {
            setEditing(null);
            setRound((r) => r + 1);
          }}
        />
      )}
    </Page>
  );
}

function Gaps({ gaps, onEdit, onChanged }: { gaps: Gap[]; onEdit: (e: Editing) => void; onChanged: () => void }) {
  const toast = useToast();

  async function open(gap: Gap) {
    try {
      const { draft, questions } = await api.gap(gap.key);
      onEdit({ gap, author: draft.author, body: { id: draft.id, source: draft.source, title: draft.title, text: draft.text, version: draft.version, questions } });
    } catch (e) {
      toast((e as Error).message, { bad: true });
      onChanged();
    }
  }
  async function dismiss(gap: Gap) {
    try {
      await api.dismissGap(gap.question);
      toast("Question dismissed", { undo: () => api.dismissGap(gap.question, false).then(onChanged) });
    } catch (e) {
      toast((e as Error).message, { bad: true });
    }
    onChanged();
  }

  return (
    <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
      {gaps.map((g, i) => (
        <li key={g.key} className={`flex flex-col p-6 ${i ? "card" : "hero"}`}>
          <div className="flex items-start gap-4">
            <div className="mr-auto min-w-0">
              <span className={`badge ${i ? (g.article ? "badge-warn" : "badge-accent") : "badge-white"}`}>{g.article ? "Unclear article" : "No article"}</span>
              <h2 className="mt-3 text-lg leading-snug">{g.question}</h2>
            </div>
            <button className={`btn btn-sm btn-icon -mt-1.5 -mr-2 ${i ? "btn-quiet" : "btn-clear border-transparent bg-transparent"}`} aria-label={`Dismiss: ${g.question}`} title="Dismiss" onClick={() => dismiss(g)}><X size={16} /></button>
          </div>
          <div className="my-5 flex items-center gap-4">
            {i ? <Ring share={g.unsolved / g.chats}>{g.unsolved}</Ring> : <span className="text-[44px] leading-none font-semibold tracking-tight tabular-nums">{g.unsolved}</span>}
            <p className={i ? "text-muted" : ""}>
              of {g.chats} chats unsolved<br />
              {g.article ? `“${g.article.title}”` : topic(g.topic)}
            </p>
          </div>
          <div className="mt-auto flex items-center gap-2">
            <button className={`btn ${i ? "" : "btn-white"}`} onClick={() => open(g)}><Pencil size={15} aria-hidden="true" /> {g.article ? "Edit article" : "Write article"}</button>
            {g.conversations[0] && <Link className={`btn ${i ? "btn-quiet" : "btn-clear"}`} to={`/dashboard/conversations/${g.conversations[0]}`}>Latest chat</Link>}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Articles({ onEdit }: { onEdit: (e: Editing) => void }) {
  const [query, setQuery] = useState("");
  const [asked, setAsked] = useState("");
  const [history, setHistory] = useState<Article | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const { data, error, refresh } = usePolling(() => api.knowledgeBase(asked), 60000, [asked]);
  if (error && !data) return <Failed error={error} retry={refresh} />;
  const groups: Record<string, Article[]> = {};
  for (const a of data ?? []) (groups[asked ? "Best match first" : a.source] ??= []).push(a);
  return (
    <>
      <SearchField label="Ask like a customer" value={query} onChange={setQuery} className="w-full max-w-lg" />
      {!data ? <Loading /> : !data.length ? <div className="card"><Empty icon={FileSearch}>No article matches</Empty></div> : (
        <div className={`gap-5 ${asked ? "" : "lg:columns-2"}`}>
          {Object.entries(groups).map(([name, articles]) => (
            <section key={name} className="card mb-5 break-inside-avoid">
              <CardHead icon={BookOpen} title={name}><span className="badge">{articles.length}</span></CardHead>
              <ul className="rows">
                {articles.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-6 py-4">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{a.title}</p>
                      <p className="line-clamp-2 max-w-prose text-muted">{a.text}</p>
                    </div>
                    {a.version > 1 && <button className="btn btn-quiet btn-sm max-sm:hidden" onClick={() => setHistory(a)}><HistoryIcon size={15} aria-hidden="true" /> v{a.version}<span className="sr-only">, history</span></button>}
                    <button className="btn btn-sm btn-icon" title="Edit" aria-label={`Edit ${a.title}`} onClick={() => onEdit({ body: { id: a.id, source: a.source, title: a.title, text: a.text, version: a.version, questions: [] } })}><Pencil size={15} /></button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {history && <History article={history} onClose={() => setHistory(null)} onRestored={() => (setHistory(null), refresh())} />}
    </>
  );
}

function History({ article, onClose, onRestored }: { article: Article; onClose: () => void; onRestored: () => void }) {
  const [versions, setVersions] = useState<ArticleVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.articleHistory(article.id).then(setVersions, (e: Error) => setError(e.message));
  }, [article.id]);
  return (
    <Dialog title={article.title} onClose={onClose} wide>
      {error && <p role="alert" className="mb-3 rounded-xl bg-bad-soft px-3 py-2 text-bad">{error}</p>}
      {!versions ? !error && <Loading /> : (
        <ol className="space-y-3">
          {versions.map((v, i) => (
            <li key={v.version} className="well p-4">
              <div className="flex items-center justify-between gap-3">
                <p><span className="font-semibold">Version {v.version}</span> <span className="text-muted">{v.by}{v.at && `, ${clock(v.at)}`}</span></p>
                {v.removed ? <span className="badge">Removed</span> : i === 0 ? <span className="badge badge-good">Live</span> : (
                  <button className="btn btn-sm" onClick={() => api.restoreArticle(article.id, v.version).then(onRestored, (e: Error) => setError(e.message))}>Restore</button>
                )}
              </div>
              <p className="mt-2 max-w-prose">{v.text}</p>
              {v.note && <p className="mt-1 text-muted">{v.note}</p>}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}

/** Edit on the left, on the right what the change does to every known question. */
function Editor({ body: initial, gap, author, onClose, onPublished }: Editing & { onClose: () => void; onPublished: () => void }) {
  const { staff } = useSession();
  const toast = useToast();
  const [body, setBody] = useState(initial);
  const [sections, setSections] = useState<string[]>([]);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const lead = staff.role === "lead";
  const ready = body.title.trim().length >= 3 && body.text.trim().length >= 20 && body.source !== "";

  useEffect(() => {
    api.sections().then((all) => {
      setSections(all);
      setBody((b) => (b.source ? b : { ...b, source: all[0] }));
    }, (e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    setCheck(null);
    if (!ready) return;
    let live = true;
    const timer = setTimeout(() => api.checkArticle(body).then((c) => live && (setCheck(c), setError(null)), (e: Error) => live && setError(e.message)), 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [body, ready]);

  async function run(call: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await call();
      toast(done);
      onPublished();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const worse = check?.broken.length ?? 0;
  const field = <K extends "source" | "title" | "text">(key: K) => ({ value: body[key], onChange: (e: { target: { value: string } }) => setBody({ ...body, [key]: e.target.value }) });

  return (
    <Dialog title={initial.id ? "Edit article" : "New article"} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[1fr_18rem]">
        <form
          id="article"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api.publishArticle({ ...body, reason }), "Published. Fern uses it from now on");
          }}
        >
          <label className="label">Title
            <input required minLength={3} maxLength={120} className="field" {...field("title")} />
          </label>
          <label className="label">Section
            <select className="field" disabled={initial.id != null} {...field("source")}>
              {sections.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className="label">Answer
            <textarea required minLength={20} maxLength={3000} rows={8} className="field leading-5" {...field("text")} />
          </label>
          {author && <p className="text-muted">Started from a reply by {author}</p>}
        </form>

        <div className="well space-y-5 self-start p-4" aria-live="polite">
          {body.questions.length > 0 && (
            <div>
              <h3 className="mb-2">Customers asked{gap && ` ${since(gap.last_at)}`}</h3>
              <ul className="space-y-1.5">
                {body.questions.map((q) => {
                  const hit = check?.targets.find((t) => t.question === q);
                  return (
                    <li key={q} className="flex gap-2">
                      <span className="mt-0.5 w-3.5 shrink-0">{hit && (hit.answered ? <Check size={14} className="text-good" aria-label="Answered" /> : <X size={14} className="text-bad" aria-label="Not answered" />)}</span>
                      {q}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-2">Other answers</h3>
            {!ready ? <p className="text-muted">Write an answer first</p> : !check ? !error && <p role="status" className="text-muted">Checking</p> : worse === 0 ? (
              <p className="flex gap-2"><Check size={14} className="mt-0.5 shrink-0 text-good" /> None of {check.known} known questions gets a worse answer</p>
            ) : (
              <ul className="space-y-2">
                {check.broken.map((b) => (
                  <li key={b.question} className="rounded-xl bg-bad-soft px-3 py-2">
                    <p className="font-medium">{b.question}</p>
                    <p className="text-bad">{b.after === b.before || b.after === body.title ? `Would lose “${b.before}”` : `“${b.after}” instead of “${b.before}”`}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {worse > 0 && lead && (
            <label className="label">Reason to publish anyway
              <input className="field" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mt-4 rounded-xl bg-bad-soft px-3 py-2 text-bad">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {initial.id && lead && (removing ? (
          <>
            <input autoFocus className="field w-48" placeholder="Reason to remove" aria-label="Reason to remove" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            <button className="btn" disabled={busy || !reason.trim()} onClick={() => run(() => api.removeArticle(initial.id!, reason), "Article removed")}>Remove</button>
          </>
        ) : (
          <button className="btn btn-quiet" onClick={() => setRemoving(true)}><Trash2 size={16} aria-hidden="true" /> Remove article</button>
        ))}
        <button className="btn ml-auto" onClick={onClose}>Close</button>
        <button form="article" className="btn btn-primary" disabled={busy || !check || (worse > 0 && !(lead && reason.trim()))}>Publish</button>
      </div>
    </Dialog>
  );
}
