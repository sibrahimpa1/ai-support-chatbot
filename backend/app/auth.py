"""Staff accounts and sessions."""

from __future__ import annotations

import json
import secrets
from datetime import timedelta
from typing import Any

from app.security import check_password, hash_password
from app.store import Store, digest, iso, utcnow

SESSION_HOURS = 12
COOKIE = "fernway_session"


class Accounts:
    def __init__(self, store: Store):
        self.store = store

    @staticmethod
    def public(row: dict[str, Any]) -> dict[str, Any]:
        """What the browser may see: never the password hash."""
        return {
            "id": row["id"], "name": row["name"], "email": row["email"], "role": row["role"],
            "skills": json.loads(row["skills"]), "capacity": row["capacity"], "status": row["status"],
        }

    def create(self, name: str, email: str, role: str, password: str | None = None,
               skills: tuple[str, ...] = (), capacity: int = 5) -> dict[str, Any]:
        staff_id = self.store.execute(
            "INSERT INTO staff (name, email, role, password_hash, skills, capacity)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (name, email.lower(), role, hash_password(password) if password else None,
             json.dumps(list(skills)), capacity),
        )
        return self.get(staff_id)  # type: ignore[return-value]

    def get(self, staff_id: int) -> dict[str, Any] | None:
        row = self.store.one("SELECT * FROM staff WHERE id = ?", (staff_id,))
        return self.public(row) if row else None

    def all(self) -> list[dict[str, Any]]:
        return [self.public(r) for r in self.store.query("SELECT * FROM staff ORDER BY id")]

    def update(self, staff_id: int, skills: list[str] | None, capacity: int | None) -> None:
        if skills is not None:
            self.store.execute("UPDATE staff SET skills = ? WHERE id = ?", (json.dumps(skills), staff_id))
        if capacity is not None:
            self.store.execute("UPDATE staff SET capacity = ? WHERE id = ?", (capacity, staff_id))

    def by_password(self, email: str, password: str) -> dict[str, Any] | None:
        row = self.store.one("SELECT * FROM staff WHERE email = ?", (email.strip().lower(),))
        ok = check_password(password, row["password_hash"] if row else None)
        return self.public(row) if row and ok else None

    def open_session(self, staff_id: int) -> str:
        token = secrets.token_urlsafe(32)
        with self.store.tx():
            self.store.execute("DELETE FROM sessions WHERE expires_at < ?", (iso(utcnow()),))
            self.store.execute("INSERT INTO sessions VALUES (?, ?, ?)",
                               (digest(token), staff_id,
                                iso(utcnow() + timedelta(hours=SESSION_HOURS))))
        return token

    def by_session(self, token: str | None) -> dict[str, Any] | None:
        if not token:
            return None
        row = self.store.one(
            "SELECT s.* FROM staff s JOIN sessions x ON x.staff_id = s.id"
            " WHERE x.token_hash = ? AND x.expires_at > ?", (digest(token), iso(utcnow())))
        return self.public(row) if row else None

    def close_session(self, token: str | None) -> None:
        if token:
            self.store.execute("DELETE FROM sessions WHERE token_hash = ?", (digest(token),))
