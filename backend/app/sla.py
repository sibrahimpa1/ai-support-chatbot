"""Reply targets, counted in opening hours only.

A chat that arrives on Saturday at 12:50 with a 30 minute target is due on Monday at
8:20, not in the middle of the weekend.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from app.store import iso, parse

ZONE = ZoneInfo("America/Denver")
HOURS = {**{d: (time(8), time(18)) for d in range(5)}, 5: (time(9), time(13))}  # Monday = 0
HOLIDAYS = {(1, 1), (7, 4), (12, 25)}

# Minutes of opening time, by priority.
REPLY = {"urgent": 15, "high": 30, "normal": 120, "low": 480}
RESOLVE = {"urgent": 240, "high": 480, "normal": 1200, "low": 2400}


def opening(day: date) -> tuple[datetime, datetime] | None:
    if day.weekday() not in HOURS or (day.month, day.day) in HOLIDAYS:
        return None
    start, end = HOURS[day.weekday()]
    # Combined in local time and compared in UTC, so clock changes come out right.
    return (datetime.combine(day, start, ZONE).astimezone(timezone.utc),
            datetime.combine(day, end, ZONE).astimezone(timezone.utc))


def is_open(at: datetime) -> bool:
    hours = opening(at.astimezone(ZONE).date())
    return bool(hours and hours[0] <= at < hours[1])


def next_opening(at: datetime) -> datetime:
    day = at.astimezone(ZONE).date()
    while True:
        hours = opening(day)
        if hours and at < hours[1]:
            return max(at.astimezone(timezone.utc), hours[0])
        day += timedelta(days=1)


def add_minutes(start: datetime, minutes: float) -> datetime:
    left = timedelta(minutes=minutes)
    at = next_opening(start)
    while True:
        closes = opening(at.astimezone(ZONE).date())[1]  # type: ignore[index]
        if at + left <= closes:
            return at + left
        left -= closes - at
        at = next_opening(closes)


def minutes_between(a: datetime, b: datetime) -> float:
    """Opening minutes from a to b; negative when b is earlier."""
    if b < a:
        return -minutes_between(b, a)
    total, day, last = timedelta(), a.astimezone(ZONE).date(), b.astimezone(ZONE).date()
    while day <= last:
        if hours := opening(day):
            total += max(timedelta(), min(b, hours[1]) - max(a, hours[0]))
        day += timedelta(days=1)
    return total.total_seconds() / 60


def state(ticket: dict[str, Any], now: datetime) -> dict[str, Any]:
    """What this ticket is waiting for and how long is left."""
    if ticket["status"] == "resolved":
        end = ticket["first_agent_reply_at"] or ticket["resolved_at"]
        due = add_minutes(parse(ticket["created_at"]), REPLY[ticket["priority"]])
        return {"phase": "done", "due_at": iso(due), "minutes_left": None,
                "breached": bool(end) and parse(end) > due, "paused": False}
    if not ticket["first_agent_reply_at"]:
        phase, since, target = "first_reply", ticket["created_at"], REPLY[ticket["priority"]]
    elif ticket["waiting_since"]:
        phase, since, target = "next_reply", ticket["waiting_since"], REPLY[ticket["priority"]]
    else:
        # The ball is with the customer: only the overall target keeps running.
        phase, since, target = "resolve", ticket["created_at"], RESOLVE[ticket["priority"]]
    due = add_minutes(parse(since), target)
    promised = parse(ticket["promise_due"]) if ticket["promise_due"] else None
    if promised and (phase == "resolve" or promised < due):
        # The customer was told a time on the clock, so opening hours do not stretch it.
        left = (promised - now).total_seconds() / 60
        return {"phase": "promise", "due_at": iso(promised), "minutes_left": round(left),
                "breached": promised <= now, "paused": False}
    left = minutes_between(now, due)
    return {"phase": phase, "due_at": iso(due), "minutes_left": round(left), "breached": due <= now,
            "paused": not is_open(now)}
