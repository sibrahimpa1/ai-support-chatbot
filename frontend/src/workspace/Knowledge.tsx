import { Check, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, type Article, type ArticleBody, type ArticleVersion, type Check as CheckResult, type Gap } from "../api";
import { clock, since, topic } from "../format";
import { useSession } from "../session";
import { Dialog, Empty, Failed, Loading, Tabs, usePolling, useToast } from "../ui";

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
    <div className="mx-auto max-w-5xl px-4 py-6">
      <div className="mb-3 flex items-center justify-between">
        <h1 className="text-xl font-semibold">Knowledge</h1>
        <button className="btn" onClick={() => setEditing({ body: { id: null, source: "", title: "", text: "", questions: [], version: null } })}>New article</button>
      </div>
      <Tabs
        label="Knowledge"
        value={tab}
        onChange={(t) => navigate(`/dashboard/knowledge${t === "gaps" ? "" : "/articles"}`)}
        items={[{ id: "gaps", label: "Unanswered", count: gaps?.length }, { id: "articles", label: "Articles" }]}
      />
      <div className="pt-4">
        {tab === "articles" ? (
          <Articles key={round} onEdit={setEditing} />
        ) : error && !gaps ? (
          <Failed error={error} retry={refresh} />
        ) : !gaps ? (
          <Loading />
        ) : gaps.length === 0 ? (
          <Empty>Every common question has an answer</Empty>
        ) : (
          <Gaps gaps={gaps} onEdit={setEditing} onChanged={refresh} />
        )}
      </div>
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
    </div>
  );
}

function Gaps({ gaps, onEdit, onChanged }: { gaps: Gap[]; onEdit: (e: Editing) => void; onChanged: () => void }) {
  const toast = useToast();
  const most = Math.max(...gaps.map((g) => g.chats));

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
    <ul className="space-y-2">
      {gaps.map((g) => (
        <li key={g.key} className="panel grid items-center gap-x-6 gap-y-3 p-4 md:grid-cols-[1fr_11rem_9.5rem]">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">{g.question}</h2>
            <p className="text-muted">
              {g.article ? `Unclear in “${g.article.title}”` : `${topic(g.topic)}, no article`}
              {g.conversations[0] && <> · <Link className="link" to={`/dashboard/conversations/${g.conversations[0]}`}>Latest chat</Link></>}
            </p>
          </div>
          <div>
            <div className="flex h-2 overflow-hidden rounded-full bg-ground" aria-hidden="true">
              <span className="bg-clay" style={{ width: `${(g.unsolved / most) * 100}%` }} />
              <span className="bg-[#dcc3a8]" style={{ width: `${((g.chats - g.unsolved) / most) * 100}%` }} />
            </div>
            <p className="mt-1 text-xs text-muted tabular-nums">{g.unsolved} of {g.chats} chats unsolved</p>
          </div>
          <div className="flex gap-2 md:justify-end">
            <button className="btn" onClick={() => open(g)}>{g.article ? "Edit article" : "Write article"}</button>
            <button className="btn btn-quiet btn-icon" aria-label={`Dismiss: ${g.question}`} title="Dismiss" onClick={() => dismiss(g)}><X size={16} /></button>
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
      <input type="search" className="field mb-5 w-full max-w-md" placeholder="Ask like a customer" aria-label="Ask like a customer" value={query} onChange={(e) => setQuery(e.target.value)} />
      {!data ? <Loading /> : !data.length ? <Empty>No article matches</Empty> : (
        <div className="space-y-6">
          {Object.entries(groups).map(([name, articles]) => (
            <section key={name}>
              <h2 className="mb-2 text-base font-semibold">{name}</h2>
              <ul className="panel divide-y divide-line">
                {articles.map((a) => (
                  <li key={a.id} className="flex items-start gap-4 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">{a.title}</p>
                      <p className="line-clamp-2 max-w-prose text-muted">{a.text}</p>
                    </div>
                    {a.version > 1 && <button className="btn btn-quiet max-sm:hidden" onClick={() => setHistory(a)}>Version {a.version}</button>}
                    <button className="btn" aria-label={`Edit ${a.title}`} onClick={() => onEdit({ body: { id: a.id, source: a.source, title: a.title, text: a.text, version: a.version, questions: [] } })}>Edit</button>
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
      {error && <p role="alert" className="mb-3 text-late">{error}</p>}
      {!versions ? !error && <Loading /> : (
        <ol className="divide-y divide-line">
          {versions.map((v, i) => (
            <li key={v.version} className="py-3 first:pt-0">
              <div className="flex items-center justify-between gap-3">
                <p><span className="font-semibold">Version {v.version}</span> <span className="text-muted">{v.by}{v.at && `, ${clock(v.at)}`}</span></p>
                {i === 0 ? <span className="text-muted">Live</span> : (
                  <button className="btn" onClick={() => api.restoreArticle(article.id, v.version).then(onRestored, (e: Error) => setError(e.message))}>Restore</button>
                )}
              </div>
              <p className="mt-1 max-w-prose">{v.text}</p>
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
      <div className="grid gap-6 md:grid-cols-[1fr_17rem]">
        <form
          id="article"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => api.publishArticle({ ...body, reason }), "Published. Fern uses it from now on");
          }}
        >
          <label className="block font-medium">Title
            <input required minLength={3} maxLength={120} className="field mt-1 block w-full" {...field("title")} />
          </label>
          <label className="block font-medium">Section
            <select className="field mt-1 block w-full" disabled={initial.id != null} {...field("source")}>
              {sections.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label className="block font-medium">Answer
            <textarea required minLength={20} maxLength={3000} rows={8} className="field mt-1 block w-full leading-5" {...field("text")} />
          </label>
          {author && <p className="text-muted">Started from a reply by {author}</p>}
        </form>

        <div className="space-y-4" aria-live="polite">
          {body.questions.length > 0 && (
            <div>
              <h3 className="mb-1 font-semibold">Customers asked{gap && ` ${since(gap.last_at)}`}</h3>
              <ul className="space-y-1">
                {body.questions.map((q) => {
                  const hit = check?.targets.find((t) => t.question === q);
                  return (
                    <li key={q} className="flex gap-2">
                      <span className="mt-0.5 w-3.5 shrink-0">{hit && (hit.answered ? <Check size={14} className="text-good" aria-label="Answered" /> : <X size={14} className="text-late" aria-label="Not answered" />)}</span>
                      {q}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <div>
            <h3 className="mb-1 font-semibold">Other answers</h3>
            {!ready ? <p className="text-muted">Write an answer first</p> : !check ? !error && <p role="status" className="text-muted">Checking</p> : worse === 0 ? (
              <p className="flex gap-2"><Check size={14} className="mt-0.5 shrink-0 text-good" /> None of {check.known} known questions gets a worse answer</p>
            ) : (
              <ul className="space-y-2">
                {check.broken.map((b) => (
                  <li key={b.question} className="rounded-md bg-late-bg px-3 py-2">
                    <p className="font-medium">{b.question}</p>
                    <p className="text-late">{b.after === b.before || b.after === body.title ? `Would lose “${b.before}”` : `“${b.after}” instead of “${b.before}”`}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {worse > 0 && lead && (
            <label className="block font-medium">Reason to publish anyway
              <input className="field mt-1 block w-full" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          )}
        </div>
      </div>
      {error && <p role="alert" className="mt-4 text-late">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {initial.id && lead && (removing ? (
          <>
            <input autoFocus className="field w-48" placeholder="Reason to remove" aria-label="Reason to remove" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            <button className="btn" disabled={busy || !reason.trim()} onClick={() => run(() => api.removeArticle(initial.id!, reason), "Article removed")}>Remove</button>
          </>
        ) : (
          <button className="btn btn-quiet" onClick={() => setRemoving(true)}>Remove article</button>
        ))}
        <button className="btn ml-auto" onClick={onClose}>Close</button>
        <button form="article" className="btn btn-primary" disabled={busy || !check || (worse > 0 && !(lead && reason.trim()))}>Publish</button>
      </div>
    </Dialog>
  );
}
