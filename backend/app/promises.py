"""Promises an agent makes to a customer, and whether they are kept.

"I'll get back to you by tomorrow noon" is read from the reply with plain rules: a sentence
that says what we will do, and a time in it. The time is the shop's local time. A promise
stays open on its ticket until someone writes again, marks it done or resolves the ticket.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any

from app import sla
from app.sla import ZONE
from app.store import Conflict, Store, iso, parse, utcnow

SAME_THOUGHT = 10  # minutes in which another message still belongs to the reply that promised
FURTHEST_DAYS = 60

# Shared with the live demo, so only syntax that JavaScript reads the same way.
NUMBERS = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
           "eight": 8, "nine": 9, "ten": 10, "a couple of": 2, "a couple": 2, "couple of": 2,
           "a few": 3, "few": 3, "half an": 0.5}
WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
MINUTES = {"minute": 1, "min": 1, "hour": 60, "hr": 60}
PATTERNS = {
    "cue": r"\b(?:i|we)(?:'ll| will)\b|\byou(?:'ll| will) (?:hear|have|get|receive)\b|\b(?:i'm|i am|we're|we are) going to\b"
           r"|\bwill be (?:back|ready|fixed|done|sorted|restored|refunded|credited|replaced|sent|shipped|with you|in touch)\b",
    "not": r"(?:\b|(?='))(?:won't|will not|can't|cannot|unable|unless|(?:'ll|will) need|(?:be|is|are|'re) (?:closed|open))\b",
    "span": r"\b(?:in|within)\s+(?:the\s+)?(?:next\s+)?(?:[0-9]{1,2}\s*(?:-|to|or)\s*)?"
            r"([0-9]{1,3}|half an|a couple of|a couple|couple of|a few|few|an?|one|two|three|four|five|six|seven|eight|nine|ten)?\s*"
            r"((?:business|working)\s+)?(minute|min|hour|hr|day|week)s?\b",
    "day": r"\b(today|tonight|tomorrow|eod|this morning|this afternoon|this evening|end of (?:the |this )?(?:day|week)"
           r"|(?:end of )?(?:this|next) week|(?:(?:this|next) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b",
    "date": r"\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?"
            r"|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.? ([0-9]{1,2})(?:st|nd|rd|th)?\b",
    "past": r"\b(?:from|since|last|every|until|of)\s+$",
    "clock": r"\b([0-9]{1,2})(?::([0-9]{2}))?\s*(am|pm)\b",
    "bare": r"\b(?:by|at|before|around)\s+([0-9]{1,2})(?::([0-9]{2}))?(?=\s*(?:$|[,;)]|today\b|tomorrow\b|tonight\b|on\b|if\b|and\b))",
    "part": r"\b(morning|noon|midday|lunch|afternoon|evening|tonight)\b",
}
_RE = {k: re.compile(p) for k, p in PATTERNS.items()}
PARTS = {"morning": 12 * 60, "noon": 12 * 60, "midday": 12 * 60, "lunch": 13 * 60, "afternoon": 17 * 60,
         "evening": 21 * 60, "tonight": 21 * 60}
DAY_END = 18 * 60  # on a day the shop is closed


@dataclass
class Found:
    text: str
    due: datetime


def _at(day: date, minutes: int) -> datetime:
    return datetime(day.year, day.month, day.day, minutes // 60, minutes % 60, tzinfo=ZONE).astimezone(timezone.utc)


def _closing(day: date) -> datetime:
    hours = sla.opening(day)
    return hours[1] if hours else _at(day, DAY_END)


def _named_day(words: str, today: date) -> date:
    if words == "tomorrow":
        return today + timedelta(days=1)
    monday = today - timedelta(days=today.weekday())
    if words.endswith("next week"):
        return monday + timedelta(days=11)
    if words.endswith("week"):
        return today + timedelta(days=(4 - today.weekday()) % 7)
    if words.split()[-1] in WEEKDAYS:
        wanted = WEEKDAYS.index(words.split()[-1])
        if words.startswith("this ") and wanted == today.weekday():
            return today
        if words.startswith("next "):
            return monday + timedelta(days=7 + wanted)
        return today + timedelta(days=(wanted - today.weekday() - 1) % 7 + 1)
    return today


def _open_days(today: date, count: int) -> date:
    day = today
    while count:
        day += timedelta(days=1)
        count -= sla.opening(day) is not None
    return day


def _clock(sentence: str) -> int | None:
    """Minutes after midnight. "By 5" means the afternoon and "by 9" the morning."""
    m = _RE["clock"].search(sentence)
    half = m.group(3) if m else None
    m = m or _RE["bare"].search(sentence)
    if not m:
        return None
    hour, minute = int(m.group(1)), int(m.group(2) or 0)
    if not 1 <= hour <= 12 or minute > 59:
        return None
    half = half or ("am" if 8 <= hour <= 11 else "pm")
    return (hour % 12 + (12 if half == "pm" else 0)) * 60 + minute


def _due(sentence: str, now: datetime) -> datetime | None:
    today = now.astimezone(ZONE).date()
    day: date | None = None
    named = ""
    span = _RE["span"].search(sentence)
    if span and (span.group(1) or span.group(3) in MINUTES):
        word = span.group(1) or "one"
        count = NUMBERS[word] if word in NUMBERS else int(word)
        if span.group(3) in MINUTES:
            return now + timedelta(minutes=count * MINUTES[span.group(3)])
        count = int(count * (7 if span.group(3) == "week" else 1))
        day = _open_days(today, min(count, FURTHEST_DAYS)) if span.group(2) else today + timedelta(days=count)
    if day is None:
        for m in _RE["day"].finditer(sentence):
            if not _RE["past"].search(sentence[:m.start()]):
                named = m.group(1)
                day = _named_day(named, today)
                break
    if day is None and (m := _RE["date"].search(sentence)):
        month, number = MONTHS.index(m.group(1)[:3]) + 1, int(m.group(2))
        for year in (today.year, today.year + 1):
            try:
                day = date(year, month, number)
            except ValueError:
                return None
            if day >= today:
                break
    minutes = _clock(sentence)
    if minutes is None and (part := _RE["part"].search(sentence)):
        minutes = PARTS[part.group(1)]
    if day is None:
        if minutes is None:
            return None
        due = _at(today, minutes)
        return due if due > now else _at(today + timedelta(days=1), minutes)
    if minutes is not None:
        return _at(day, minutes)
    due = _closing(day)
    return due if due > now or day != today else _at(day, 23 * 60 + 59)


def find(text: str, now: datetime) -> Found | None:
    """The earliest promise in a reply. Questions and refusals are not promises."""
    best: Found | None = None
    clean = re.sub(r"\b([aApP])\.\s?[mM]\b(?:\.(?!\s+[A-Z]|\s*$))?", r"\1m", text.replace("’", "'"))
    for m in re.finditer(r"[^.!?\n]+(?:[.!?](?=\S)[^.!?\n]*)*[.!?]*", clean):
        sentence = re.sub(r"\s+", " ", m.group()).strip()
        low = sentence.lower()
        if low.endswith("?") or not _RE["cue"].search(low) or _RE["not"].search(low):
            continue
        due = _due(low, now)
        if due and now < due <= now + timedelta(days=FURTHEST_DAYS) and (best is None or due < best.due):
            best = Found(sentence[:200], due)
    return best


def label(due: datetime, now: datetime) -> str:
    """"today, 5 PM MT", "Thu, 12 PM MT" or "Jan 4, 5 PM MT", in the shop's time."""
    at, today = due.astimezone(ZONE), now.astimezone(ZONE).date()
    away = (at.date() - today).days
    day = {0: "today", 1: "tomorrow", -1: "yesterday"}.get(away) or (f"{at:%a}" if 0 < away < 7 else f"{at:%b} {at.day}")
    return f"{day}, {at.hour % 12 or 12}{f':{at.minute:02d}' if at.minute else ''} {'PM' if at.hour >= 12 else 'AM'} MT"


class Promises:
    def __init__(self, store: Store):
        self.store = store

    def open_for(self, ticket_id: int) -> dict[str, Any] | None:
        return self.store.one("SELECT * FROM promises WHERE ticket_id = ? AND closed_at IS NULL", (ticket_id,))

    def get(self, promise_id: int) -> dict[str, Any]:
        row = self.store.one("SELECT * FROM promises WHERE id = ?", (promise_id,))
        if row is None:
            raise LookupError("Promise not found")
        return row

    @staticmethod
    def view(row: dict[str, Any], now: datetime) -> dict[str, Any]:
        due = parse(row["due_at"])
        return {k: row[k] for k in ("id", "by", "text", "due_at")} | {"label": label(due, now), "late": due <= now}

    def preview(self, ticket_id: int, text: str) -> dict[str, Any]:
        """What sending this text would do."""
        now, found = utcnow(), find(text, utcnow())
        current = self.open_for(ticket_id)
        return {
            "promise": {"text": found.text, "due_at": iso(found.due), "label": label(found.due, now),
                        "closed": not sla.is_open(found.due - timedelta(minutes=1))} if found else None,
            "keeps": bool(current) and self._answered(current, now),
        }

    @staticmethod
    def _answered(row: dict[str, Any], now: datetime) -> bool:
        return now - parse(row["made_at"]) >= timedelta(minutes=SAME_THOUGHT)

    def replied(self, ticket_id: int, message: dict[str, Any], keeps: bool | None, track: bool) -> None:
        """An agent wrote. Call inside the transaction that stored the message."""
        now = parse(message["created_at"])
        current = self.open_for(ticket_id)
        if current and (self._answered(current, now) if keeps is None else keeps):
            self._close(current["id"], "reply", now)
            current = None
        found = find(message["content"], now) if track else None
        if found:
            if current:
                self._close(current["id"], "moved", now)
            self.store.execute("INSERT INTO promises (ticket_id, message_id, by, text, made_at, due_at)"
                               " VALUES (?, ?, ?, ?, ?, ?)",
                               (ticket_id, message["id"], message["author"], found.text, iso(now), iso(found.due)))

    def _close(self, promise_id: int, how: str, at: datetime) -> None:
        self.store.execute("UPDATE promises SET closed_at = ?, how = ? WHERE id = ?", (iso(at), how, promise_id))

    def done(self, promise_id: int, by: str) -> None:
        with self.store.tx():
            if self.get(promise_id)["closed_at"]:
                raise Conflict("This promise is already closed")
            self._close(promise_id, "done", utcnow())
            self.store.log(by, "promise.kept", f"#{self.get(promise_id)['ticket_id']}")

    def reopen(self, promise_id: int, by: str) -> None:
        with self.store.tx():
            row = self.get(promise_id)
            ticket = self.store.get_ticket(row["ticket_id"])
            if row["how"] != "done" or ticket["status"] == "resolved" or self.open_for(row["ticket_id"]):
                raise Conflict("The ticket moved on, so this cannot be undone")
            self._restore(promise_id)
            self.store.log(by, "promise.reopened", f"#{row['ticket_id']}")

    def _restore(self, promise_id: int) -> None:
        self.store.execute("UPDATE promises SET closed_at = NULL, how = NULL WHERE id = ?", (promise_id,))

    def resolved(self, ticket_id: int, at: str) -> None:
        if current := self.open_for(ticket_id):
            self._close(current["id"], "resolved", parse(at))

    def reopened(self, ticket_id: int) -> None:
        """Resolving closed the last promise. Taking that back opens it again."""
        last = self.store.one("SELECT * FROM promises WHERE ticket_id = ? ORDER BY id DESC LIMIT 1", (ticket_id,))
        if last and last["how"] == "resolved":
            self._restore(last["id"])

    def summary(self, start: datetime, end: datetime) -> dict[str, Any]:
        """Promises that were due in a period, and the share kept on time."""
        now = iso(utcnow())
        rows = self.store.query("SELECT due_at, closed_at FROM promises WHERE due_at >= ? AND due_at < ?"
                                " AND COALESCE(how, '') != 'moved' AND (closed_at IS NOT NULL OR due_at <= ?)",
                                (iso(start), iso(end), now))
        kept = sum(r["closed_at"] is not None and r["closed_at"] <= r["due_at"] for r in rows)
        return {"due": len(rows), "kept": round(kept / len(rows), 3) if rows else None}
