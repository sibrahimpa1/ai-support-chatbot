"""Turns questions the bot could not answer into articles, without breaking the ones it can.

Articles start from the markdown files. Edits live in the database as versions on
top of them. Before anything is published, every known question is asked again
against the changed help center, and a change that breaks an answer is refused.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Callable

from app.actions import ActionError
from app.knowledge_base import Chunk
from app.similarity import Similarity, cluster
from app.store import Conflict, Store, iso, utcnow

SCHEMA = """
CREATE TABLE IF NOT EXISTS article_versions (
    article_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    source TEXT NOT NULL,          -- help center section, e.g. "Shipping"
    title TEXT NOT NULL,
    text TEXT NOT NULL,
    removed INTEGER NOT NULL DEFAULT 0,
    by TEXT NOT NULL,
    at TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (article_id, version)
);
CREATE TABLE IF NOT EXISTS article_cases (  -- questions an article was published to answer
    question TEXT PRIMARY KEY,
    article_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS dismissed_gaps (
    question TEXT PRIMARY KEY,
    by TEXT NOT NULL,
    at TEXT NOT NULL
);
"""

# Handoffs that mean "the bot had no good answer", as opposed to work only a person can do.
UNSURE = ("Low confidence", "No matching", "Model requested", "Repeated uncertain")
NOT_A_QUESTION = ("greeting", "thanks", "human_handoff", "complaint")
WINDOW_DAYS = 30
MIN_CHATS = 3

_PRIVATE = [
    (re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+"), "[email]"),
    (re.compile(r"\bFW-?\s?\d{5}\b", re.I), "[order]"),
    (re.compile(r"\b(?=[A-Z0-9]*\d)[A-Z0-9]{12,}\b"), "[tracking]"),
    (re.compile(r"(?<!\w)\+?\d[\d ().-]{7,}\d(?!\w)"), "[phone]"),
]
_GREETING = re.compile(r"^\s*(hi|hello|hey|dear)\b[^.,!?]{0,30}[.,!?]\s*", re.I)


class PublishBlocked(RuntimeError):
    """The change would break answers that work today."""


def without_private_data(text: str, name: str = "") -> str:
    """Drops the greeting and anything that identifies one customer."""
    text = _GREETING.sub("", text)
    for pattern, label in _PRIVATE:
        text = pattern.sub(label, text)
    for part in name.split():
        if len(part) > 2:
            text = re.sub(rf"\b{re.escape(part)}\b", "[name]", text)
    text = text.strip()
    return text[:1].upper() + text[1:]


@dataclass(frozen=True)
class Change:
    article_id: str | None  # None creates an article
    source: str
    title: str
    text: str
    removed: bool = False


class Knowledge:
    def __init__(self, store: Store, retriever: Any, similarity: Similarity, cases_file: Path,
                 build: Callable[[list[Chunk]], Any], find: Callable[[Any, str], Any],
                 swap: Callable[[Any], None]):
        """`retriever` holds the articles from the files. `build` makes a retriever, `find` asks it a question, `swap` puts it live."""
        store.add_schema(SCHEMA)
        self.store, self.similarity = store, similarity
        self._base, self._build, self._find, self._swap = retriever.chunks, build, find, swap
        self._publishing = threading.Lock()
        self._base_cases = self._load_cases(cases_file)
        self.retriever = build(self.chunks()) if self._latest() else retriever
        swap(self.retriever)

    def _load_cases(self, path: Path) -> list[tuple[str, str]]:
        ids = {f"{c.id.split('#')[0]}:{c.title}": c.id for c in self._base}
        rows = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
        return [(r["text"], ids[r["article"]]) for r in rows if r["article"] in ids]

    # Articles ---------------------------------------------------------------

    def _latest(self) -> dict[str, dict[str, Any]]:
        rows = self.store.query("SELECT * FROM article_versions v WHERE version ="
                                " (SELECT MAX(version) FROM article_versions WHERE article_id = v.article_id)")
        return {r["article_id"]: r for r in rows}

    def chunks(self) -> list[Chunk]:
        latest = self._latest()
        edited = {i: Chunk(id=i, source=r["source"], title=r["title"], text=r["text"]) for i, r in latest.items()}
        known = {c.id for c in self._base}
        rows = [edited.get(c.id, c) for c in self._base] + [c for i, c in edited.items() if i not in known]
        return [c for c in rows if not (latest.get(c.id) or {}).get("removed")]

    def articles(self) -> list[dict[str, Any]]:
        latest = self._latest()
        return [c.__dict__ | {"version": r["version"] if (r := latest.get(c.id)) else 1,
                              "updated_at": r["at"] if r else None, "updated_by": r["by"] if r else None}
                for c in self.chunks()]

    def sections(self) -> dict[str, str]:
        return {c.source: c.id.split("#")[0] for c in self._base}

    def history(self, article_id: str) -> list[dict[str, Any]]:
        rows = self.store.query("SELECT * FROM article_versions WHERE article_id = ? ORDER BY version DESC",
                                (article_id,))
        if not rows:
            rows = [self._first_version(c) for c in self._base if c.id == article_id]
        return rows

    @staticmethod
    def _first_version(c: Chunk) -> dict[str, Any]:
        return {"article_id": c.id, "version": 1, "source": c.source, "title": c.title, "text": c.text,
                "removed": 0, "by": "Help center files", "at": None, "note": ""}

    # Checking and publishing --------------------------------------------------

    def _apply(self, change: Change) -> tuple[str, list[Chunk]]:
        sections = self.sections()
        if change.source not in sections:
            raise ValueError("Unknown section")
        current = self.chunks()
        article_id = change.article_id or f"{sections[change.source]}#new"
        new = Chunk(id=article_id, source=change.source, title=change.title, text=change.text)
        if change.removed:
            return article_id, [c for c in current if c.id != article_id]
        if any(c.id == article_id for c in current):
            return article_id, [new if c.id == article_id else c for c in current]
        return article_id, current + [new]

    def _cases(self) -> list[tuple[str, str]]:
        mine = self.store.query("SELECT question, article_id FROM article_cases")
        return self._base_cases + [(r["question"], r["article_id"]) for r in mine]

    def check(self, change: Change, questions: list[str] = ()) -> dict[str, Any]:
        """Ask every known question before and after the change."""
        article_id, chunks = self._apply(change)
        candidate = self._build(chunks)
        broken, passed, cases = [], 0, self._cases()
        for question, expected in cases:
            before, after = self._find(self.retriever, question), self._find(candidate, question)
            if after and after.chunk.id == expected:
                passed += 1
            elif before and before.chunk.id == expected:
                broken.append({"question": question, "before": before.chunk.title,
                               "after": after.chunk.title if after else None})
        targets = []
        for question in dict.fromkeys(questions):
            hit = self._find(candidate, question)
            targets.append({"question": question, "answered": bool(hit) and hit.chunk.id == article_id,
                            "article": hit.chunk.title if hit else None})
        return {"known": len(cases), "passed": passed, "broken": broken, "targets": targets}

    def publish(self, change: Change, by: dict[str, Any], questions: list[str] = (),
                version: int | None = None, reason: str = "", action: str = "article.published") -> dict[str, Any]:
        """Check, save a new version and put it live, one publisher at a time."""
        with self._publishing:
            history = self.history(change.article_id) if change.article_id else []
            if change.article_id and not history:
                raise LookupError("Article not found")
            if version is not None and history[0]["version"] != version:
                raise Conflict(f"{history[0]['by']} changed this article in the meantime")
            result = self.check(change, questions)
            if result["broken"]:
                if by["role"] != "lead" or not reason.strip():
                    n = len(result["broken"])
                    raise PublishBlocked(f"{n} known question{'s' if n > 1 else ''} would get a worse answer")
            with self.store.tx():
                article_id = change.article_id
                if article_id is None:
                    n = self.store.one("SELECT COUNT(DISTINCT article_id) AS n FROM article_versions"
                                       " WHERE article_id LIKE '%#n%'")["n"]
                    article_id = f"{self.sections()[change.source]}#n{n + 1}"
                elif history[0]["at"] is None:
                    self._save(history[0] | {"at": ""})
                number = (history[0]["version"] if history else 0) + 1
                self._save({"article_id": article_id, "version": number, "source": change.source,
                            "title": change.title, "text": change.text, "removed": int(change.removed),
                            "by": by["name"], "at": iso(utcnow()), "note": reason.strip()})
                if change.removed:
                    self.store.execute("DELETE FROM article_cases WHERE article_id = ?", (article_id,))
                for t in result["targets"]:
                    if t["answered"]:
                        self.store.execute("INSERT OR REPLACE INTO article_cases VALUES (?, ?)",
                                           (without_private_data(t["question"]), article_id))
                detail = f"version {number}"
                if result["broken"]:
                    detail += f", despite {len(result['broken'])} worse answers: {reason.strip()}"
                self.store.log(by["name"], action, change.title, detail)
            self.retriever = self._build(self.chunks())
            self._swap(self.retriever)
            return {"id": article_id, "version": number, "check": result}

    def _save(self, row: dict[str, Any]) -> None:
        cols = ("article_id", "version", "source", "title", "text", "removed", "by", "at", "note")
        self.store.execute(f"INSERT INTO article_versions ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                           tuple(row[c] for c in cols))

    def restore(self, article_id: str, version: int, by: dict[str, Any], reason: str = "") -> dict[str, Any]:
        old = next((v for v in self.history(article_id) if v["version"] == version), None)
        if old is None:
            raise LookupError("Version not found")
        if old["removed"]:
            raise ActionError("This version is a removal. Remove the article instead.")
        change = Change(article_id, old["source"], old["title"], old["text"], bool(old["removed"]))
        return self.publish(change, by, reason=reason, action="article.restored")

    def remove(self, article_id: str, by: dict[str, Any], reason: str = "") -> dict[str, Any]:
        current = next((c for c in self.chunks() if c.id == article_id), None)
        if current is None:
            raise LookupError("Article not found")
        change = Change(article_id, current.source, current.title, current.text, removed=True)
        return self.publish(change, by, reason=reason, action="article.removed")

    # Gaps -------------------------------------------------------------------

    def gaps(self) -> list[dict[str, Any]]:
        """Groups of similar questions that ended badly, the costliest first."""
        return [gap for gap, _ in self._gaps()]

    def _gaps(self) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
        chats = self._questions()
        if not chats:
            return []
        articles = self.articles()
        vectors = self.similarity.vectors([c["question"] for c in chats])
        scores = vectors @ self.similarity.vectors([f"{a['title']}. {a['text']}" for a in articles]).T
        for chat, row in zip(chats, scores):
            chat["score"], chat["article"] = float(row.max()), articles[int(row.argmax())]
        # A chat from before its article was fixed says nothing about the article now.
        keep = [i for i, c in enumerate(chats) if not (
            (c["article"]["updated_at"] or "") >= c["at"] and c["score"] >= self.similarity.covered)]
        dismissed = [r["question"] for r in self.store.query("SELECT question FROM dismissed_gaps")]
        hidden = self.similarity.vectors(dismissed) if dismissed else None

        found = []
        for group in cluster(vectors[keep], self.similarity.same):
            members = [chats[keep[i]] for i in group]
            unsolved = [m for m in members if m["bad"]]
            if len(members) < MIN_CHATS or len(unsolved) < 2 or len(unsolved) * 3 < len(members):
                continue
            middle = self._typical(members)
            if hidden is not None and (hidden @ self.similarity.vector(middle["question"])).max() >= self.similarity.same:
                continue
            found.append((self._gap(middle, members, unsolved), members))
        return sorted(found, key=lambda g: (-g[0]["unsolved"], -g[0]["chats"]))

    def _typical(self, members: list[dict[str, Any]]) -> dict[str, Any]:
        """The wording closest to all the others, a real question if there is one."""
        wordings = list({m["question"]: m for m in members}.values())
        block = self.similarity.vectors([m["question"] for m in wordings])
        closeness = block @ block.sum(axis=0)
        return max(zip(wordings, closeness), key=lambda w: (w[0]["question"].endswith("?"), w[1]))[0]

    def _questions(self) -> list[dict[str, Any]]:
        """The first real question of each recent chat, and whether the bot failed at it."""
        marks = ", ".join("?" * len(NOT_A_QUESTION))
        rows = self.store.query(f"""
            SELECT c.id, c.csat, c.intent, c.customer_name, c.created_at AS at, t.reason, t.assignee,
                   (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user'
                     AND LENGTH(m.content) > 8 ORDER BY m.id LIMIT 1) AS question
            FROM conversations c LEFT JOIN tickets t ON t.id =
                 (SELECT MIN(id) FROM tickets WHERE conversation_id = c.id)
            WHERE c.created_at >= ? AND COALESCE(c.intent, 'other') NOT IN ({marks})
              AND c.id NOT IN (SELECT conversation_id FROM incident_chats)
            ORDER BY c.created_at DESC LIMIT 1500""",
            (iso(utcnow() - timedelta(days=WINDOW_DAYS)), *NOT_A_QUESTION))
        for r in rows:
            handed = (r["reason"] or "").startswith(UNSURE)
            r["handed"], r["bad"] = handed, handed or (r["csat"] is not None and r["csat"] <= 2)
        return [r for r in rows if r["question"]]

    def _gap(self, middle: dict[str, Any], members: list[dict[str, Any]], unsolved: list[dict[str, Any]]
             ) -> dict[str, Any]:
        near = middle["article"] if middle["score"] >= self.similarity.covered else None
        intents = [m["intent"] for m in members if m["intent"]]
        return {
            "key": hashlib.sha256(middle["question"].encode()).hexdigest()[:12],
            "question": without_private_data(middle["question"], middle["customer_name"]),
            "topic": max(set(intents), key=intents.count) if intents else "other",
            "chats": len(members), "unsolved": len(unsolved),
            "handed": sum(m["handed"] for m in members),
            "unhappy": sum(m["csat"] is not None and m["csat"] <= 2 for m in members),
            "last_at": max(m["at"] for m in members),
            "article": {"id": near["id"], "title": near["title"]} if near else None,
            "questions": list(dict.fromkeys(without_private_data(m["question"], m["customer_name"])
                                            for m in members))[:8],
            "conversations": [m["id"] for m in unsolved[:5]],
        }

    def draft(self, key: str, sections: dict[str, str]) -> dict[str, Any] | None:
        """A first version in the team's own words: the fullest reply an agent gave to this question."""
        gap, members = next(((g, m) for g, m in self._gaps() if g["key"] == key), (None, []))
        if gap is None:
            return None
        replies = [(without_private_data(m["content"], chat["customer_name"]), m["author"])
                   for chat in members if chat["handed"]
                   for m in self.store.get_messages(chat["id"]) if m["role"] == "agent"]
        text, author = max(replies, key=lambda r: len(r[0]), default=("", None))
        if gap["article"]:
            current = next(a for a in self.articles() if a["id"] == gap["article"]["id"])
            return gap | {"draft": {k: current[k] for k in ("id", "source", "title", "text", "version")}
                          | {"author": None, "replies": 0}}
        stem = sections.get(gap["topic"], "company")
        source = next((name for name, s in self.sections().items() if s == stem), next(iter(self.sections())))
        title = gap["question"].rstrip("?. ")
        return gap | {"draft": {"id": None, "source": source, "title": title + "?", "text": text, "version": None, "author": author,
                                "replies": len(replies)}}

    def dismiss(self, question: str, by: str) -> None:
        self.store.execute("INSERT OR REPLACE INTO dismissed_gaps VALUES (?, ?, ?)", (question, by, iso(utcnow())))
        self.store.log(by, "gap.dismissed", question)

    def undismiss(self, question: str) -> None:
        self.store.execute("DELETE FROM dismissed_gaps WHERE question = ?", (question,))


