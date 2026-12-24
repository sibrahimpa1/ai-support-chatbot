"""Promises agents make: read from the reply, shown until kept, counted when late."""

from datetime import datetime, timedelta, timezone

import pytest

from app import promises
from app.promises import find, label
from app.sla import ZONE
from app.store import iso, parse, utcnow
from tests.conftest import Customer, sign_in

THURSDAY = datetime(2026, 11, 19, 10, 30, tzinfo=ZONE)  # 10:30 in Denver, a normal working day


def due(text, now=THURSDAY):
    found = find(text, now.astimezone(timezone.utc))
    return found and f"{found.due.astimezone(ZONE):%a %b %-d %H:%M}"


@pytest.mark.parametrize("text, when", [
    ("I'll get back to you within the hour.", "Thu Nov 19 11:30"),
    ("Your points will be back in half an hour", "Thu Nov 19 11:00"),
    ("We’ll call you in 2-3 hours.", "Thu Nov 19 13:30"),
    ("I will check with the warehouse and write to you by 3 p.m. today.", "Thu Nov 19 15:00"),
    ("I'll write by 3 p.m. Is that fine?", "Thu Nov 19 15:00"),
    ("You'll hear from me by the end of the day", "Thu Nov 19 18:00"),
    ("I'll have an answer tonight", "Thu Nov 19 21:00"),
    ("I'll look at it tomorrow morning.", "Fri Nov 20 12:00"),
    ("I'm going to call them tomorrow at 9:15 and write to you", "Fri Nov 20 09:15"),
    ("We'll send the part by Saturday", "Sat Nov 21 13:00"),  # closes at 1 PM
    ("I'll get back to you on Thursday", "Thu Nov 26 18:00"),
    ("We'll ship it within 2 business days", "Sat Nov 21 13:00"),
    ("We'll ship it in 3 business days", "Mon Nov 23 18:00"),
    ("I'll check again next week", "Fri Nov 27 18:00"),
    ("I'll have news by the end of next week", "Fri Nov 27 18:00"),
    ("We'll have it fixed by the end of the week", "Fri Nov 20 18:00"),
    ("I'll refund it by December 1st, noon", "Tue Dec 1 12:00"),
    ("I'll write by 9", "Fri Nov 20 09:00"),  # 9 AM has passed, so tomorrow
    ("I'll check in a week. You'll hear from me tomorrow by 10 am", "Fri Nov 20 10:00"),  # the earliest one
])
def test_reads_when_something_was_promised(text, when):
    assert due(text) == when


@pytest.mark.parametrize("text", [
    "Could you send me a photo by tomorrow?", "Will I hear from you tomorrow?", "I can't promise anything for today",
    "You can return it within 60 days.", "You'll need to send it back within 60 days", "We'll need the photo by tomorrow",
    "Your order from Monday was refunded.", "I'll look into the order from Monday", "Standard shipping takes 3-5 business days",
    "I'll separate 2 items for you", "I'm on it.", "We'll be closed tomorrow", "I'll have it today by 9 am", "", "...", "I'll be back in 400 days",
])
def test_leaves_everything_else_alone(text):
    assert due(text) is None


def test_clock_changes_and_year_ends_come_out_right():
    # The night of 1 November 2026 has 25 hours. "Tomorrow at 9" is still 9 on the clock.
    saturday = datetime(2026, 10, 31, 12, 0, tzinfo=ZONE)
    assert due("I'll write tomorrow at 9 am", saturday) == "Sun Nov 1 09:00"
    assert find("I'll write tomorrow at 9 am", saturday).due - saturday.astimezone(timezone.utc) == timedelta(hours=22)
    assert due("I'll write by January 4", datetime(2026, 12, 30, 9, 0, tzinfo=ZONE)) == "Mon Jan 4 18:00"
    assert due("We'll do it in 1 business day", datetime(2026, 12, 24, 9, 0, tzinfo=ZONE)) == "Sat Dec 26 13:00"


def test_labels_are_in_the_shops_time():
    now = THURSDAY.astimezone(timezone.utc)
    at = lambda *a: label(datetime(2026, *a, tzinfo=ZONE).astimezone(timezone.utc), now)
    assert at(11, 19, 17, 0) == "today, 5 PM MT"
    assert at(11, 20, 0, 30) == "tomorrow, 12:30 AM MT"
    assert at(11, 23, 12, 0) == "Mon, 12 PM MT"
    assert at(12, 1, 9, 0) == "Dec 1, 9 AM MT"


# In the inbox ------------------------------------------------------------------------------


@pytest.fixture
def desk(client, visitor, monkeypatch):
    """A ticket and a clock that can be moved."""
    clock = {"now": THURSDAY.astimezone(timezone.utc)}
    import app.main as web
    import app.reports as reports
    import app.store as store
    for module in (promises, web, reports, store):
        monkeypatch.setattr(module, "utcnow", lambda: clock["now"])

    class Desk:
        ticket_id = None

        def later(self, **by):
            clock["now"] += timedelta(**by)

        def reply(self, content, **extra):
            res = client.post(f"/api/tickets/{self.ticket_id}/reply", json={"content": content, **extra})
            assert res.status_code == 200, res.text
            return res.json()

        def ticket(self):
            return next(t for t in client.get("/api/tickets").json() if t["id"] == self.ticket_id)

        def set(self, status):
            return client.patch(f"/api/tickets/{self.ticket_id}", json={"status": status}).json()

        def kept(self):
            return client.get("/api/report").json()["promises"]["now"]

    visitor.say("agent please")
    d = Desk()
    d.ticket_id = visitor.ticket()["id"]
    return d


def test_a_promise_is_the_next_deadline_until_it_is_kept(desk, visitor):
    desk.reply("Let me ask the warehouse. I'll get back to you by 3 pm.")
    t = desk.ticket()
    assert t["promise"]["label"] == "today, 3 PM MT" and t["promise"]["by"] == "Maya Lindqvist"
    assert t["sla"]["phase"] == "promise" and t["sla"]["minutes_left"] == 270 and not t["sla"]["breached"]
    assert visitor.get("messages").json()["promise"] == "today, 3 PM MT"
    desk.later(hours=5)
    t = desk.ticket()
    assert t["sla"]["breached"] and t["promise"]["late"]
    assert visitor.get("messages").json()["promise"] is None  # a missed time is not repeated to the customer
    desk.reply("It is on its way.")
    assert desk.ticket()["promise"] is None and desk.kept() == {"due": 1, "kept": 0}


def test_a_second_message_right_away_does_not_keep_it(desk):
    desk.reply("I'll get back to you tomorrow morning.")
    desk.later(minutes=2)
    desk.reply("One more thing, which size is it?")
    assert desk.ticket()["promise"]["label"] == "tomorrow, 12 PM MT"
    desk.reply("Sorry, I'll get back to you by 4 pm today.")  # corrected, not kept
    assert desk.ticket()["promise"]["label"] == "today, 4 PM MT"
    desk.later(hours=1)
    desk.reply("Done, it ships today.")
    assert desk.ticket()["promise"] is None and desk.kept() == {"due": 0, "kept": None}  # counted once it is due
    desk.later(hours=6)
    assert desk.kept() == {"due": 1, "kept": 1}


def test_the_agent_decides_what_counts(desk, client):
    path = f"/api/tickets/{desk.ticket_id}/promise"
    seen = client.post(path, json={"content": "We'll sort it out by Sunday"}).json()
    assert seen["promise"]["label"] == "Sun, 6 PM MT" and seen["promise"]["closed"] and not seen["keeps"]
    desk.reply("We'll sort it out by Sunday", track=False)
    assert desk.ticket()["promise"] is None
    desk.reply("I'll write tomorrow")
    desk.later(hours=2)
    assert client.post(path, json={"content": "Still checking"}).json() == {"promise": None, "keeps": True}
    desk.reply("Still checking", keeps=False)
    assert desk.ticket()["promise"]["label"] == "tomorrow, 6 PM MT"


def test_done_and_resolve_can_both_be_taken_back(desk, client):
    desk.reply("I'll write tomorrow")
    promise = desk.ticket()["promise"]["id"]
    assert client.post(f"/api/promises/{promise}/done").status_code == 200
    assert client.post(f"/api/promises/{promise}/done").status_code == 409
    assert desk.ticket()["promise"] is None
    assert client.post(f"/api/promises/{promise}/reopen").status_code == 200
    desk.set("resolved")
    assert desk.ticket()["promise"] is None
    assert client.post(f"/api/promises/{promise}/reopen").status_code == 409
    desk.set("in_progress")
    assert desk.ticket()["promise"]["id"] == promise
    assert client.post("/api/promises/999/done").status_code == 404
    client.post("/api/auth/sign-out")
    assert client.post(f"/api/promises/{promise}/done").status_code == 401


def test_a_waiting_customer_still_comes_first(desk, visitor):
    desk.reply("I'll write next week")
    visitor.say("One more question")
    t = desk.ticket()
    assert t["sla"]["phase"] == "next_reply" and t["promise"]
    desk.reply("Sure, ask away")
    assert desk.ticket()["sla"]["phase"] == "promise"


def test_a_retried_reply_promises_once(desk, client):
    for _ in range(2):
        desk.reply("I'll write tomorrow", client_id="reply-0001")
    assert client.app.state.store.one("SELECT COUNT(*) AS n FROM promises")["n"] == 1


def test_an_announcement_to_everyone_does_not_keep_a_promise(desk, client, visitor):
    incident = client.post("/api/incidents", json={"title": "agent please", "reply": "We know about it."}).json()
    client.app.state.store.execute("INSERT OR IGNORE INTO incident_chats (conversation_id, incident_id, at) VALUES (?, ?, ?)",
                                   (visitor.id, incident["id"], iso(utcnow())))
    desk.reply("I'll write tomorrow")
    desk.later(hours=1)
    client.post(f"/api/incidents/{incident['id']}/resolve", json={"message": "Fixed."})
    assert desk.ticket()["promise"]


def test_the_sample_data_has_promises_kept_and_missed(settings):
    from app.main import create_app
    from fastapi.testclient import TestClient
    with TestClient(create_app(settings.model_copy(update={"seed_demo_data": True}))) as c:
        sign_in(c)
        due = [t["promise"] for t in c.get("/api/tickets?status=active").json() if t["promise"]]
        assert {p["late"] for p in due} == {True, False}
        kept = c.get("/api/report?days=30").json()["promises"]["now"]
        assert kept["due"] > 10 and 0.4 < kept["kept"] < 0.95
