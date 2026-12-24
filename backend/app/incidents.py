"""Notices when many customers suddenly report the same thing, and answers them together."""

from __future__ import annotations

import json
import math
import threading
import time
from datetime import timedelta
from typing import Any

import numpy as np

from app.similarity import Similarity, centroid, cluster
from app.store import Conflict, Store, iso, utcnow

SCHEMA = """
CREATE TABLE IF NOT EXISTS incidents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    status TEXT NOT NULL,          -- suggested | active | resolved | dismissed
    topic TEXT,
    vector TEXT NOT NULL,          -- centre of the matching messages
    expected REAL,                 -- usual number of such chats in the same time span
    reply TEXT NOT NULL DEFAULT '',
    resolution TEXT NOT NULL DEFAULT '',
    detected_at TEXT NOT NULL,
    opened_at TEXT, opened_by TEXT,
    closed_at TEXT, closed_by TEXT
);
CREATE TABLE IF NOT EXISTS incident_chats (
    conversation_id TEXT PRIMARY KEY,  -- a chat belongs to one incident
    incident_id INTEGER NOT NULL REFERENCES incidents(id),
    at TEXT NOT NULL,
    told INTEGER NOT NULL DEFAULT 0    -- got the holding reply
);
CREATE INDEX IF NOT EXISTS idx_incident_chats ON incident_chats(incident_id);
"""

WINDOW = timedelta(hours=2)
BASELINE = timedelta(days=14)
MIN_CHATS = 4
CHANCE = 1e-4
SCAN_EVERY = 10.0  # seconds
SKIP = ("greeting", "thanks", "human_handoff")
HOLDING = "We know about this problem and we're working on it. We'll write to you here as soon as it's fixed. Sorry for the trouble."


def chance_of(count: int, expected: float) -> float:
    """Poisson probability of at least `count` chats when `expected` are usual."""
    term = total = math.exp(-expected)
    for k in range(1, count):
        term *= expected / k
        total += term
    return max(0.0, 1 - total)


class Incidents:
    def __init__(self, store: Store, similarity: Similarity):
        store.add_schema(SCHEMA)
        self.store, self.similarity = store, similarity
        self._scan_lock = threading.Lock()
        self._scanned = 0.0

    # Reading ------------------------------------------------------------------

    def all(self) -> list[dict[str, Any]]:
        rows = self.store.query(
            "SELECT * FROM incidents WHERE status != 'dismissed' ORDER BY CASE status WHEN 'active' THEN 0"
            " WHEN 'suggested' THEN 1 ELSE 2 END, id DESC LIMIT 50")
        return [self.view(r) for r in rows]

    def get(self, incident_id: int) -> dict[str, Any]:
        row = self.store.one("SELECT * FROM incidents WHERE id = ?", (incident_id,))
        if row is None:
            raise LookupError("Incident not found")
        return row

    def view(self, row: dict[str, Any]) -> dict[str, Any]:
        chats = self.store.query("""
            SELECT c.id, c.customer_name, i.at, i.told, t.id AS ticket_id, t.status AS ticket_status,
                   (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user'
                     ORDER BY m.id LIMIT 1) AS message
            FROM incident_chats i JOIN conversations c ON c.id = i.conversation_id
            LEFT JOIN tickets t ON t.id = (SELECT MAX(id) FROM tickets WHERE conversation_id = c.id)
            WHERE i.incident_id = ? ORDER BY i.at DESC""", (row["id"],))
        return {k: v for k, v in row.items() if k != "vector"} | {
            "chats": chats, "open_tickets": sum((c["ticket_status"] or "resolved") != "resolved" for c in chats)}

    def by_chat(self) -> dict[str, dict[str, Any]]:
        """The unresolved incident each chat belongs to."""
        return {r["conversation_id"]: {"id": r["id"], "title": r["title"], "status": r["status"]}
                for r in self.store.query("SELECT c.conversation_id, i.id, i.title, i.status FROM incident_chats c"
                                          " JOIN incidents i ON i.id = c.incident_id"
                                          " WHERE i.status IN ('suggested', 'active')")}

    # Detection ------------------------------------------------------------------

    def _match(self, text: str, statuses: tuple[str, ...]) -> dict[str, Any] | None:
        marks = ", ".join("?" * len(statuses))
        rows = self.store.query(f"SELECT * FROM incidents WHERE status IN ({marks})", statuses)
        if not rows:
            return None
        scores = np.array([json.loads(r["vector"]) for r in rows]) @ self.similarity.vector(text)
        best = int(scores.argmax())
        return rows[best] if scores[best] >= self.similarity.same else None

    def scan(self, force: bool = False) -> None:
        """Look for a spike. Cheap to call often: it runs at most every few seconds."""
        if not self._scan_lock.acquire(blocking=force):
            return
        try:
            if force or time.monotonic() - self._scanned >= SCAN_EVERY:
                self._scan()
                self._scanned = time.monotonic()
        finally:
            self._scan_lock.release()

    def _scan(self) -> None:
        now, marks = utcnow(), ", ".join("?" * len(SKIP))
        rows = self.store.query(f"""
            SELECT c.id, c.intent, c.created_at AS at, i.incident_id,
                   (SELECT content FROM messages m WHERE m.conversation_id = c.id AND m.role = 'user'
                     ORDER BY m.id LIMIT 1) AS text
            FROM conversations c LEFT JOIN incident_chats i ON i.conversation_id = c.id
            WHERE c.created_at >= ? AND COALESCE(c.intent, 'other') NOT IN ({marks})
            ORDER BY c.created_at""", (iso(now - WINDOW - BASELINE), *SKIP))
        rows = [r for r in rows if r["text"]]
        since = iso(now - WINDOW)
        recent = [r for r in rows if r["at"] >= since and r["incident_id"] is None]
        earlier = [r for r in rows if r["at"] < since]

        # Chats that joined a spike we already know.
        left = []
        for r in recent:
            known = self._match(r["text"], ("suggested", "active"))
            if known:
                self._link(known["id"], r["id"], r["at"])
            else:
                left.append(r)
        if len(left) < MIN_CHATS:
            return
        vectors = self.similarity.vectors([r["text"] for r in left])
        past = self.similarity.vectors([r["text"] for r in earlier]) if earlier else None
        for group in cluster(vectors, self.similarity.same):
            if len(group) < MIN_CHATS:
                break
            centre = centroid(vectors[group])
            usual = int((past @ centre >= self.similarity.same).sum()) if past is not None else 0
            # Never assume "zero": a topic nobody asked about before still gets a small rate.
            expected = max(usual, 1) * (WINDOW / BASELINE)
            if chance_of(len(group), expected) > CHANCE or self._recently_closed(centre, now):
                continue
            middle = left[group[int((vectors[group] @ centre).argmax())]]
            with self.store.tx():
                incident_id = self.store.execute(
                    "INSERT INTO incidents (title, status, topic, vector, expected, reply, detected_at)"
                    " VALUES (?, 'suggested', ?, ?, ?, ?, ?)",
                    (middle["text"][:80], middle["intent"], json.dumps([round(float(x), 5) for x in centre]),
                     round(expected, 2), HOLDING, iso(now)))
                for i in group:
                    self._link(incident_id, left[i]["id"], left[i]["at"])

    def _recently_closed(self, centre: np.ndarray, now) -> bool:
        rows = self.store.query("SELECT vector FROM incidents WHERE status IN ('dismissed', 'resolved')"
                                " AND closed_at >= ?", (iso(now - WINDOW),))
        return any(float(np.array(json.loads(r["vector"])) @ centre) >= self.similarity.same for r in rows)

    def _link(self, incident_id: int, conv_id: str, at: str, told: bool = False) -> bool:
        return self.store.changed("INSERT OR IGNORE INTO incident_chats (conversation_id, incident_id, at, told)"
                                  " VALUES (?, ?, ?, ?)", (conv_id, incident_id, at, int(told))) > 0

    # Answering --------------------------------------------------------------------

    def holding_reply(self, conv_id: str, text: str) -> str | None:
        """The reply for a new chat about a known problem. Given once: a customer who
        writes again gets the normal treatment."""
        incident = self._match(text, ("active",))
        if incident is None or self.store.one("SELECT 1 FROM incident_chats WHERE conversation_id = ?", (conv_id,)):
            return None
        self._link(incident["id"], conv_id, iso(utcnow()), told=True)
        return incident["reply"]

    # Decisions ----------------------------------------------------------------------

    def _move(self, incident_id: int, allowed: tuple[str, ...], **fields: Any) -> dict[str, Any]:
        row = self.get(incident_id)
        if row["status"] not in allowed:
            raise Conflict(f"This incident is already {row['status']}")
        self.store.execute(f"UPDATE incidents SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?",
                           (*fields.values(), incident_id))
        return self.get(incident_id)

    def _tell(self, incident_id: int, text: str, by: str, only_new: bool) -> int:
        """Write to every linked chat once, as the person who decided it."""
        rows = self.store.query("SELECT conversation_id FROM incident_chats WHERE incident_id = ?"
                                + (" AND told = 0" if only_new else ""), (incident_id,))
        for r in rows:
            message = self.store.add_message(r["conversation_id"], "agent", text, author=by)
            ticket = self.store.open_ticket_for(r["conversation_id"])
            if ticket and not ticket["first_agent_reply_at"]:
                self.store.update_ticket(ticket["id"], first_agent_reply_at=message["created_at"])
        self.store.execute("UPDATE incident_chats SET told = 1 WHERE incident_id = ?", (incident_id,))
        return len(rows)

    def report(self, title: str, reply: str, by: str) -> dict[str, Any]:
        """Open an incident before customers notice it."""
        with self.store.tx():
            vector = json.dumps([round(float(x), 5) for x in self.similarity.vector(title)])
            incident_id = self.store.execute(
                "INSERT INTO incidents (title, status, vector, reply, detected_at) VALUES (?, 'suggested', ?, ?, ?)",
                (title, vector, reply, iso(utcnow())))
            return self.open(incident_id, title, reply, by)

    def open(self, incident_id: int, title: str, reply: str, by: str) -> dict[str, Any]:
        with self.store.tx():
            row = self._move(incident_id, ("suggested",), status="active", title=title, reply=reply,
                             opened_by=by, opened_at=iso(utcnow()))
            told = self._tell(incident_id, reply, by, only_new=True)
            self.store.log(by, "incident.opened", title, f"wrote to {told} customers")
            return self.view(row)

    def edit(self, incident_id: int, reply: str, by: str) -> dict[str, Any]:
        with self.store.tx():
            row = self._move(incident_id, ("active",), reply=reply)
            self.store.log(by, "incident.edited", row["title"], reply)
            return self.view(row)

    def dismiss(self, incident_id: int, by: str) -> None:
        with self.store.tx():
            row = self._move(incident_id, ("suggested",), status="dismissed", closed_by=by, closed_at=iso(utcnow()))
            self.store.execute("DELETE FROM incident_chats WHERE incident_id = ?", (incident_id,))
            self.store.log(by, "incident.dismissed", row["title"])

    def resolve(self, incident_id: int, message: str, by: str) -> tuple[dict[str, Any], list[int]]:
        """Tell everyone it is fixed. Returns the tickets that are still open."""
        with self.store.tx():
            row = self._move(incident_id, ("active",), status="resolved", resolution=message,
                             closed_by=by, closed_at=iso(utcnow()))
            told = self._tell(incident_id, message, by, only_new=False)
            self.store.log(by, "incident.resolved", row["title"], f"wrote to {told} customers")
            view = self.view(row)
            return view, [c["ticket_id"] for c in view["chats"] if (c["ticket_status"] or "resolved") != "resolved"]
