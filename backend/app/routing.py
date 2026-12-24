"""Who gets a ticket: skill first, then the lightest load, then whoever waited longest.

Every assignment stores the comparison behind it, so "why me?" has an answer.
"""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from app import sla
from app.auth import Accounts
from app.store import Store, iso, utcnow

SCHEMA = """
CREATE TABLE IF NOT EXISTS presence (
    ticket_id INTEGER NOT NULL,
    staff_id INTEGER NOT NULL,
    typing INTEGER NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (ticket_id, staff_id)
);
"""
PRESENCE_SECONDS = 15
# A ticket costs its owner this much of their capacity.
WEIGHT = {"urgent": 2, "high": 1.5, "normal": 1, "low": 0.5}


def rank(ticket: dict[str, Any], people: list[dict[str, Any]], load: dict[int, float],
         last_assigned: dict[int, str | None]) -> list[dict[str, Any]]:
    """Every person, best candidate first, with the reason they can or cannot take it."""
    rows = []
    cost = WEIGHT[ticket["priority"]]
    for p in people:
        used = load.get(p["id"], 0)
        skilled = ticket["category"] in p["skills"]
        if p["status"] != "available":
            why, fits = "Away", False
        elif used and used + cost > p["capacity"]:  # an urgent ticket counts double, but one always fits
            why, fits = f"Full, {used:g} of {p['capacity']}", False
        else:
            why = f"{'Has the skill' if skilled else 'Other skills'}, load {used:g} of {p['capacity']}"
            fits = True
        rows.append({"staff_id": p["id"], "name": p["name"], "fits": fits, "skilled": skilled,
                     "load": used, "why": why})
    capacity = {p["id"]: p["capacity"] for p in people}
    rows.sort(key=lambda r: (not r["fits"], not r["skilled"], r["load"] / max(capacity[r["staff_id"]], 1),
                             last_assigned.get(r["staff_id"]) or "", r["staff_id"]))
    return rows


class Router:
    def __init__(self, store: Store, accounts: Accounts):
        self.store, self.accounts = store, accounts
        store.add_schema(SCHEMA)

    def loads(self) -> dict[int, float]:
        load: dict[int, float] = {}
        for t in self.store.query("SELECT assignee_id, priority FROM tickets"
                                  " WHERE status != 'resolved' AND assignee_id IS NOT NULL"):
            load[t["assignee_id"]] = load.get(t["assignee_id"], 0) + WEIGHT[t["priority"]]
        return load

    def assign(self, ticket_id: int) -> dict[str, Any] | None:
        """Give an unowned ticket to the best person, or leave it queued when nobody fits."""
        with self.store.tx():
            ticket = self.store.get_ticket(ticket_id)
            if ticket is None or ticket["assignee_id"] or ticket["status"] == "resolved":
                return None
            last = {r["id"]: r["last_assigned_at"] for r in self.store.query("SELECT id, last_assigned_at FROM staff")}
            ranked = rank(ticket, self.accounts.all(), self.loads(), last)
            best = next((r for r in ranked if r["fits"]), None)
            # Someone without the skill only gets it when waiting would be worse.
            if best and not best["skilled"] and ticket["priority"] not in ("high", "urgent"):
                has_expert = any(r["skilled"] for r in ranked)
                best = None if has_expert else best
            routing = json.dumps({"by": "routing", "considered": ranked})
            if best is None:
                if json.dumps(ticket["routing"]) != routing:
                    self.store.execute("UPDATE tickets SET routing = ? WHERE id = ?", (routing, ticket_id))
                return None
            self.store.update_ticket(ticket_id, assignee_id=best["staff_id"], assignee=best["name"],
                                     routing=routing)
            self.store.execute("UPDATE staff SET last_assigned_at = ? WHERE id = ?",
                               (iso(utcnow()), best["staff_id"]))
            return best

    def drain(self) -> int:
        """Hand out queued tickets, the one due soonest first."""
        now, given = utcnow(), 0
        with self.store.tx():
            waiting = [t for t in self.store.list_tickets("active") if not t["assignee_id"]]
            for t in sorted(waiting, key=lambda t: sla.state(t, now)["due_at"]):
                given += self.assign(t["id"]) is not None
        return given

    def give(self, ticket_id: int, person: dict[str, Any] | None, by: str,
             expected_version: int | None = None) -> None:
        """A person decided: record that instead of a ranking."""
        self.store.update_ticket(
            ticket_id, expected_version, assignee_id=person["id"] if person else None,
            assignee=person["name"] if person else None,
            routing=json.dumps({"by": by, "considered": []}))

    def set_status(self, person: dict[str, Any], status: str) -> int:
        """Going away returns tickets nobody has answered yet; coming back takes from the queue."""
        with self.store.tx():
            self.store.execute("UPDATE staff SET status = ? WHERE id = ?", (status, person["id"]))
            moved = 0
            if status == "away":
                moved = self.store.changed(
                    "UPDATE tickets SET assignee_id = NULL, assignee = NULL, version = version + 1"
                    " WHERE assignee_id = ? AND status = 'open' AND first_agent_reply_at IS NULL",
                    (person["id"],))
            self.drain()
            return moved

    # Collision detection ------------------------------------------------------

    def seen(self, ticket_id: int, staff_id: int, typing: bool) -> list[dict[str, Any]]:
        """Record a heartbeat and return who else has the ticket open."""
        with self.store.tx():
            self.store.execute(
                "INSERT INTO presence VALUES (?, ?, ?, ?) ON CONFLICT (ticket_id, staff_id)"
                " DO UPDATE SET typing = excluded.typing, seen_at = excluded.seen_at",
                (ticket_id, staff_id, int(typing), iso(utcnow())))
            return [p for p in self.present() if p["ticket_id"] == ticket_id and p["staff_id"] != staff_id]

    def left(self, ticket_id: int, staff_id: int) -> None:
        self.store.execute("DELETE FROM presence WHERE ticket_id = ? AND staff_id = ?", (ticket_id, staff_id))

    def present(self) -> list[dict[str, Any]]:
        since = iso(utcnow() - timedelta(seconds=PRESENCE_SECONDS))
        return [{**r, "typing": bool(r["typing"])} for r in self.store.query(
            "SELECT p.ticket_id, p.staff_id, p.typing, s.name FROM presence p"
            " JOIN staff s ON s.id = p.staff_id WHERE p.seen_at >= ?", (since,))]
