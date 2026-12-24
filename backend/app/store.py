"""SQLite persistence for conversations, messages, tickets and everything around them.

The `Store` serialises access through one lock and one connection. `tx()` groups
reads and writes into a single transaction, so a check and the write that
depends on it can never interleave with another request.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    customer_email TEXT,
    status TEXT NOT NULL DEFAULT 'bot_active',  -- bot_active | resolved | escalated | closed
    intent TEXT,
    csat INTEGER,                               -- 1 (thumbs down) or 5 (thumbs up)
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    token_hash TEXT,                            -- the customer's secret for this chat
    verified_email TEXT,                        -- set by a one-time code
    verified_until TEXT
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    role TEXT NOT NULL,                          -- user | assistant | agent | system | note
    content TEXT NOT NULL,
    intent TEXT,
    confidence REAL,
    response_ms INTEGER,
    sources TEXT,
    created_at TEXT NOT NULL,
    author TEXT,
    client_id TEXT,                              -- idempotency key chosen by the sender
    meta TEXT
);
CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    status TEXT NOT NULL DEFAULT 'open',         -- open | in_progress | resolved
    priority TEXT NOT NULL DEFAULT 'normal',     -- low | normal | high | urgent
    category TEXT,
    reason TEXT NOT NULL,
    summary TEXT NOT NULL,
    assignee TEXT,
    created_at TEXT NOT NULL,
    first_agent_reply_at TEXT,
    resolved_at TEXT,
    assignee_id INTEGER,
    routing TEXT,
    version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS promises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    message_id INTEGER NOT NULL REFERENCES messages(id),
    by TEXT NOT NULL,
    text TEXT NOT NULL,
    made_at TEXT NOT NULL,
    due_at TEXT NOT NULL,
    closed_at TEXT,                              -- NULL while the customer is still waiting for it
    how TEXT                                     -- reply | done | resolved | moved (a newer one replaced it)
);
CREATE TABLE IF NOT EXISTS staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL,                          -- agent | lead
    password_hash TEXT,
    skills TEXT NOT NULL DEFAULT '[]',
    capacity INTEGER NOT NULL DEFAULT 5,
    status TEXT NOT NULL DEFAULT 'available',    -- available | away
    last_assigned_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    staff_id INTEGER NOT NULL REFERENCES staff(id),
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    subject TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT ''
);
"""

INDEXES = """
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client
    ON messages(conversation_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_sent ON messages(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tickets_conv ON tickets(conversation_id);
CREATE INDEX IF NOT EXISTS idx_promises_ticket ON promises(ticket_id, closed_at);
CREATE INDEX IF NOT EXISTS idx_conversations_created ON conversations(created_at);
"""

# Columns added after the first release. Databases created before them are upgraded in place.
ADDED_COLUMNS = {
    "conversations": {"token_hash": "TEXT", "verified_email": "TEXT", "verified_until": "TEXT"},
    "messages": {"author": "TEXT", "client_id": "TEXT", "meta": "TEXT"},
    "tickets": {"assignee_id": "INTEGER", "routing": "TEXT", "version": "INTEGER NOT NULL DEFAULT 1"},
}


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds")


def parse(ts: str) -> datetime:
    return datetime.fromisoformat(ts)


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Conflict(RuntimeError):
    """Someone else changed the row since the caller last read it."""


class Store:
    def __init__(self, path: Path | str):
        if str(path) != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        # isolation_level=None: transactions are opened explicitly by tx().
        self._conn = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None,
                                     timeout=10)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._depth = 0
        self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.execute("PRAGMA foreign_keys = ON")
        self.add_schema(SCHEMA)
        for table, columns in ADDED_COLUMNS.items():
            self.add_columns(table, columns)
        self.add_schema(INDEXES)

    def add_schema(self, script: str) -> None:
        with self._lock:
            self._conn.executescript(script)

    def add_columns(self, table: str, columns: dict[str, str]) -> None:
        have = {r["name"] for r in self.query(f"PRAGMA table_info({table})")}
        for name, kind in columns.items():
            if name not in have:
                self.execute(f"ALTER TABLE {table} ADD COLUMN {name} {kind}")

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def query(self, sql: str, params: tuple = ()) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, params).fetchall()]

    def one(self, sql: str, params: tuple = ()) -> dict[str, Any] | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def execute(self, sql: str, params: tuple = ()) -> int:
        with self._lock:
            return self._conn.execute(sql, params).lastrowid or 0

    def changed(self, sql: str, params: tuple = ()) -> int:
        """Run a write and return how many rows it touched."""
        with self._lock:
            return self._conn.execute(sql, params).rowcount

    @contextmanager
    def tx(self):
        """One atomic unit of work. Nested calls join the outer transaction."""
        with self._lock:
            if self._depth == 0:
                self._conn.execute("BEGIN IMMEDIATE")
            self._depth += 1
            try:
                yield self
            except BaseException:
                self._depth -= 1
                if self._depth == 0:
                    self._conn.execute("ROLLBACK")
                raise
            self._depth -= 1
            if self._depth == 0:
                self._conn.execute("COMMIT")

    # Conversations ---------------------------------------------------------

    def create_conversation(
        self, customer_name: str, customer_email: str | None = None, at: datetime | None = None,
        token: str | None = None,
    ) -> dict[str, Any]:
        conv_id = secrets.token_hex(8)
        ts = iso(at or utcnow())
        self.execute(
            "INSERT INTO conversations (id, customer_name, customer_email, created_at, updated_at,"
            " token_hash) VALUES (?, ?, ?, ?, ?, ?)",
            (conv_id, customer_name, customer_email, ts, ts, digest(token) if token else None),
        )
        return self.get_conversation(conv_id)  # type: ignore[return-value]

    def get_conversation(self, conv_id: str) -> dict[str, Any] | None:
        return self.one("SELECT * FROM conversations WHERE id = ?", (conv_id,))

    def customer_conversation(self, conv_id: str, token: str | None) -> dict[str, Any] | None:
        """The conversation, only if `token` is the secret handed out when it was created."""
        conv = self.get_conversation(conv_id)
        expected = (conv or {}).get("token_hash") or digest("no such conversation")
        ok = hmac.compare_digest(expected, digest(token or ""))
        return conv if conv and conv["token_hash"] and ok else None

    def update_conversation(self, conv_id: str, at: datetime | None = None, **fields: Any) -> None:
        fields["updated_at"] = iso(at or utcnow())
        cols = ", ".join(f"{k} = ?" for k in fields)
        self.execute(f"UPDATE conversations SET {cols} WHERE id = ?", (*fields.values(), conv_id))

    def list_conversations(self, status: str | None = None, limit: int = 50,
                           search: str | None = None) -> list[dict[str, Any]]:
        sql = """
            SELECT c.id, c.customer_name, c.customer_email, c.status, c.intent, c.csat,
                   c.created_at, c.updated_at,
                   (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
                   (SELECT content FROM messages m WHERE m.conversation_id = c.id
                     ORDER BY m.id DESC LIMIT 1) AS last_message,
                   (SELECT id FROM tickets t WHERE t.conversation_id = c.id
                     ORDER BY t.id DESC LIMIT 1) AS ticket_id
            FROM conversations c WHERE 1 = 1
        """
        params: list[Any] = []
        if status:
            sql += " AND c.status = ?"
            params.append(status)
        if search:
            like = "%" + search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            sql += (" AND (c.customer_name LIKE ? ESCAPE '\\' OR c.customer_email LIKE ? ESCAPE '\\'"
                    " OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id"
                    " AND m.content LIKE ? ESCAPE '\\'))")
            params += [like, like, like]
        sql += " ORDER BY c.updated_at DESC LIMIT ?"
        return self.query(sql, (*params, limit))

    # Messages --------------------------------------------------------------

    def add_message(
        self,
        conv_id: str,
        role: str,
        content: str,
        *,
        intent: str | None = None,
        confidence: float | None = None,
        response_ms: int | None = None,
        sources: list[str] | None = None,
        author: str | None = None,
        client_id: str | None = None,
        meta: dict[str, Any] | None = None,
        at: datetime | None = None,
    ) -> dict[str, Any]:
        ts = at or utcnow()
        with self.tx():
            msg_id = self.execute(
                "INSERT INTO messages (conversation_id, role, content, intent, confidence,"
                " response_ms, sources, created_at, author, client_id, meta)"
                " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (conv_id, role, content, intent, confidence, response_ms,
                 json.dumps(sources or []), iso(ts), author, client_id,
                 json.dumps(meta) if meta else None),
            )
            self.update_conversation(conv_id, at=ts)
            row = self.one("SELECT * FROM messages WHERE id = ?", (msg_id,))
        return self._message(row)  # type: ignore[arg-type]

    @staticmethod
    def _message(row: dict[str, Any]) -> dict[str, Any]:
        row["sources"] = json.loads(row["sources"] or "[]")
        row["meta"] = json.loads(row["meta"]) if row["meta"] else None
        return row

    def get_messages(self, conv_id: str, after_id: int = 0, internal: bool = False
                     ) -> list[dict[str, Any]]:
        """Messages in order. Internal notes are left out unless asked for."""
        sql = "SELECT * FROM messages WHERE conversation_id = ? AND id > ?"
        if not internal:
            sql += " AND role != 'note'"
        return [self._message(r) for r in self.query(sql + " ORDER BY id", (conv_id, after_id))]

    def message_by_client_id(self, conv_id: str, client_id: str) -> dict[str, Any] | None:
        row = self.one("SELECT * FROM messages WHERE conversation_id = ? AND client_id = ?",
                       (conv_id, client_id))
        return self._message(row) if row else None

    def opened_with(self, client_id: str, since: datetime) -> str | None:
        """The recent chat whose first message carried this id."""
        row = self.one("SELECT conversation_id, id FROM messages WHERE client_id = ? AND created_at >= ?"
                       " ORDER BY id LIMIT 1", (client_id, iso(since)))
        earlier = row and self.one("SELECT 1 FROM messages WHERE conversation_id = ? AND id < ? AND role = 'user'",
                                   (row["conversation_id"], row["id"]))
        return row["conversation_id"] if row and not earlier else None

    # Tickets ---------------------------------------------------------------

    _TICKET = (
        "SELECT t.*, c.customer_name, c.customer_email, c.verified_email,"
        " (SELECT MAX(id) FROM messages m WHERE m.conversation_id = t.conversation_id"
        "   AND m.role != 'note') AS last_message_id,"
        " (SELECT content FROM messages m WHERE m.conversation_id = t.conversation_id"
        "   AND m.role = 'user' ORDER BY m.id DESC LIMIT 1) AS last_customer_message,"
        " (SELECT MIN(created_at) FROM messages m WHERE m.conversation_id = t.conversation_id"
        "   AND m.role = 'user' AND m.id > COALESCE((SELECT MAX(id) FROM messages a"
        "   WHERE a.conversation_id = t.conversation_id AND a.role = 'agent'), 0)) AS waiting_since,"
        " (SELECT due_at FROM promises p WHERE p.ticket_id = t.id AND p.closed_at IS NULL) AS promise_due"
        " FROM tickets t JOIN conversations c ON c.id = t.conversation_id"
    )

    @staticmethod
    def _ticket(row: dict[str, Any]) -> dict[str, Any]:
        row["routing"] = json.loads(row["routing"]) if row["routing"] else None
        return row

    def create_ticket(
        self,
        conv_id: str,
        *,
        reason: str,
        summary: str,
        priority: str = "normal",
        category: str | None = None,
        at: datetime | None = None,
    ) -> dict[str, Any]:
        ticket_id = self.execute(
            "INSERT INTO tickets (conversation_id, priority, category, reason, summary, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (conv_id, priority, category, reason, summary, iso(at or utcnow())),
        )
        return self.get_ticket(ticket_id)  # type: ignore[return-value]

    def get_ticket(self, ticket_id: int) -> dict[str, Any] | None:
        row = self.one(self._TICKET + " WHERE t.id = ?", (ticket_id,))
        return self._ticket(row) if row else None

    def open_ticket_for(self, conv_id: str) -> dict[str, Any] | None:
        row = self.one(
            "SELECT id FROM tickets WHERE conversation_id = ? AND status != 'resolved'"
            " ORDER BY id DESC LIMIT 1",
            (conv_id,),
        )
        return self.get_ticket(row["id"]) if row else None

    def list_tickets(self, status: str | None = None, conversation_id: str | None = None,
                     limit: int = 500) -> list[dict[str, Any]]:
        sql, params = self._TICKET + " WHERE 1 = 1", []
        if status == "active":
            sql += " AND t.status != 'resolved'"
        elif status:
            sql += " AND t.status = ?"
            params.append(status)
        if conversation_id:
            sql += " AND t.conversation_id = ?"
            params.append(conversation_id)
        sql += """ ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END,
                   CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1
                                   WHEN 'normal' THEN 2 ELSE 3 END,
                   t.created_at DESC LIMIT ?"""
        return [self._ticket(r) for r in self.query(sql, (*params, limit))]

    def update_ticket(self, ticket_id: int, expected_version: int | None = None,
                      **fields: Any) -> None:
        """Every write bumps `version`; pass the one you read to refuse a lost update."""
        cols = "".join(f"{k} = ?, " for k in fields)
        sql = f"UPDATE tickets SET {cols}version = version + 1 WHERE id = ?"
        params = (*fields.values(), ticket_id)
        if expected_version is not None:
            sql += " AND version = ?"
            params += (expected_version,)
        if self.changed(sql, params) == 0 and expected_version is not None:
            raise Conflict("Ticket was changed by someone else")

    # Audit -----------------------------------------------------------------

    def log(self, actor: str, action: str, subject: str, detail: str = "",
            at: datetime | None = None) -> None:
        self.execute("INSERT INTO audit (at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?)",
                     (iso(at or utcnow()), actor, action, subject, detail))

    # Metrics ---------------------------------------------------------------

    def metrics(self, days: int = 14) -> dict[str, Any]:
        since = iso(utcnow() - timedelta(days=days))
        convs = self.query("SELECT * FROM conversations WHERE created_at >= ?", (since,))
        total = len(convs)
        escalated_ids = {
            r["conversation_id"]
            for r in self.query(
                "SELECT DISTINCT conversation_id FROM tickets WHERE created_at >= ?", (since,)
            )
        } & {c["id"] for c in convs}  # an older chat can get a ticket today
        automated = total - len(escalated_ids)

        bot = self.query(
            "SELECT AVG(response_ms) AS avg_ms, COUNT(*) AS n FROM messages"
            " WHERE role = 'assistant' AND response_ms IS NOT NULL AND created_at >= ?",
            (since,),
        )[0]
        tickets = self.query("SELECT * FROM tickets WHERE created_at >= ?", (since,))

        def minutes(start: str, end: str | None) -> float | None:
            if not end:
                return None
            delta = datetime.fromisoformat(end) - datetime.fromisoformat(start)
            return delta.total_seconds() / 60

        first_reply = [m for t in tickets if (m := minutes(t["created_at"], t["first_agent_reply_at"])) is not None]
        resolution = [m for t in tickets if (m := minutes(t["created_at"], t["resolved_at"])) is not None]
        rated = [c["csat"] for c in convs if c["csat"] is not None]

        daily: dict[str, dict[str, Any]] = {}
        for i in range(days - 1, -1, -1):
            day = (utcnow() - timedelta(days=i)).date().isoformat()
            daily[day] = {"date": day, "automated": 0, "escalated": 0}
        for c in convs:
            day = c["created_at"][:10]
            if day in daily:
                daily[day]["escalated" if c["id"] in escalated_ids else "automated"] += 1

        intents: dict[str, int] = {}
        for c in convs:
            if c["intent"]:
                intents[c["intent"]] = intents.get(c["intent"], 0) + 1

        reasons: dict[str, int] = {}
        for t in tickets:
            key = t["reason"].split(" (")[0]
            reasons[key] = reasons.get(key, 0) + 1

        return {
            "period_days": days,
            "total_conversations": total,
            "automated_conversations": automated,
            "escalated_conversations": len(escalated_ids),
            "automation_rate": round(automated / total, 3) if total else 0.0,
            "escalation_rate": round(len(escalated_ids) / total, 3) if total else 0.0,
            "avg_bot_response_ms": round(bot["avg_ms"] or 0),
            "bot_messages": bot["n"],
            "open_tickets": sum(1 for t in tickets if t["status"] != "resolved"),
            "avg_agent_first_reply_min": round(sum(first_reply) / len(first_reply), 1)
            if first_reply else None,
            "avg_ticket_resolution_min": round(sum(resolution) / len(resolution), 1)
            if resolution else None,
            "csat": round(sum(1 for r in rated if r >= 4) / len(rated), 3) if rated else None,
            "csat_responses": len(rated),
            "daily": list(daily.values()),
            "intents": sorted(
                ({"intent": k, "count": v} for k, v in intents.items()),
                key=lambda x: x["count"], reverse=True,
            ),
            "escalation_reasons": sorted(
                ({"reason": k, "count": v} for k, v in reasons.items()),
                key=lambda x: x["count"], reverse=True,
            ),
        }

    def count_conversations(self) -> int:
        return self.query("SELECT COUNT(*) AS n FROM conversations")[0]["n"]
