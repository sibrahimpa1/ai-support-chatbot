"""Numbers a support lead acts on: which topics the bot solves, and where replies are late."""

from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from statistics import median
from typing import Any

from app import sla
from app.store import Store, iso, parse, utcnow


def _share(part: int, whole: int) -> float | None:
    return round(part / whole, 3) if whole else None


def _summary(chats: list[dict[str, Any]], tickets: dict[str, dict[str, Any]]) -> dict[str, Any]:
    handed = [tickets[c["id"]] for c in chats if c["id"] in tickets]
    answered = [t for t in handed if t["reply_minutes"] is not None]
    rated = [c for c in chats if c["csat"] is not None]
    return {
        "chats": len(chats),
        "solved_by_bot": _share(len(chats) - len(handed), len(chats)),
        "first_reply": round(median(t["reply_minutes"] for t in answered)) if answered else None,
        "on_time": _share(sum(t["on_time"] for t in answered), len(answered)),
        "helpful": _share(sum(c["csat"] >= 4 for c in rated), len(rated)),
        "ratings": len(rated),
    }


def report(store: Store, days: int) -> dict[str, Any]:
    now = utcnow()
    start, before = now - timedelta(days=days), now - timedelta(days=2 * days)
    chats = store.query("SELECT id, intent, csat, created_at FROM conversations WHERE created_at >= ?", (iso(before),))
    tickets: dict[str, dict[str, Any]] = {}
    for t in store.query("SELECT conversation_id, priority, assignee, created_at, first_agent_reply_at, reason"
                         " FROM tickets WHERE created_at >= ? ORDER BY id DESC", (iso(before),)):
        replied = t["first_agent_reply_at"]
        # Opening hours only: a chat from Saturday night is not 30 hours late on Monday.
        t["reply_minutes"] = sla.minutes_between(parse(t["created_at"]), parse(replied)) if replied else None
        t["on_time"] = replied is not None and t["reply_minutes"] <= sla.REPLY[t["priority"]]
        tickets[t["conversation_id"]] = t

    current = [c for c in chats if parse(c["created_at"]) >= start]
    previous = [c for c in chats if parse(c["created_at"]) < start]
    by_topic: dict[str, list] = defaultdict(list)
    for c in current:
        by_topic[c["intent"] or "other"].append(c)

    daily = {(now - timedelta(days=i)).date().isoformat(): {"bot": 0, "team": 0} for i in reversed(range(days))}
    for c in current:
        day = daily.get(c["created_at"][:10])
        if day is not None:
            day["team" if c["id"] in tickets else "bot"] += 1

    people: dict[str, list] = defaultdict(list)
    for c in current:
        t = tickets.get(c["id"])
        if t and t["assignee"] and t["reply_minutes"] is not None:
            people[t["assignee"]].append(t)

    money = store.one(
        "SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total,"
        " COALESCE(SUM(decided_by = 'policy'), 0) AS automatic FROM actions"
        " WHERE state = 'executed' AND kind = 'refund' AND executed_at >= ?", (iso(start),))
    return {
        "days": days,
        "now": _summary(current, tickets),
        "before": _summary(previous, tickets),
        "daily": [{"date": d} | v for d, v in daily.items()],
        "topics": sorted(({"topic": k} | _summary(v, tickets) for k, v in by_topic.items()),
                         key=lambda r: -r["chats"]),
        "team": sorted(({"name": k, "tickets": len(v), "first_reply": round(median(t["reply_minutes"] for t in v)),
                         "on_time": _share(sum(t["on_time"] for t in v), len(v))} for k, v in people.items()),
                       key=lambda r: -r["tickets"]),
        "refunds": money,
    }
