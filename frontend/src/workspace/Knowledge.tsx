import { useState } from "react";
import { api } from "../api";
import { Empty, Failed, Loading, usePolling } from "../ui";

export default function Knowledge() {
  const [query, setQuery] = useState("");
  const { data, error, refresh } = usePolling(() => api.knowledgeBase(query.trim()), 60000, [query.trim()]);
  return (
    <div className="mx-auto max-w-4xl px-4 py-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Knowledge</h1>
        <input type="search" className="field w-72" placeholder="Try a customer question" aria-label="Try a customer question" value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {error && !data ? <Failed error={error} retry={refresh} /> : !data ? <Loading /> : !data.length ? <Empty>No article matches</Empty> : (
        <ul className="panel divide-y divide-line">
          {data.map((a) => (
            <li key={a.id} className="px-4 py-3">
              <p className="font-semibold">{a.title} <span className="font-normal text-muted">{a.source}</span></p>
              <p className="max-w-prose text-muted">{a.text}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
