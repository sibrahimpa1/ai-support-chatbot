"""Reply targets, assignment and two agents on one ticket."""

import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app import sla
from app.routing import rank
from tests.conftest import Customer, sign_in

MT = ZoneInfo("America/Denver")


def at(text):
    return datetime.fromisoformat(text).replace(tzinfo=MT)


@pytest.mark.parametrize("start, minutes, due", [
    ("2026-12-14 09:00", 30, "2026-12-14 09:30"),
    ("2026-12-14 17:50", 30, "2026-12-15 08:20"),  # over the evening
    ("2026-12-12 12:50", 30, "2026-12-14 08:20"),  # Saturday closes at 13:00
    ("2026-12-24 17:30", 60, "2026-12-26 09:30"),  # Christmas is closed, Saturday opens at 9
    ("2026-12-13 03:00", 10, "2026-12-14 08:10"),  # Sunday
    ("2026-12-14 08:00", 1200, "2026-12-15 18:00"),  # exactly two working days
])
def test_due_times_count_opening_hours(start, minutes, due):
    assert sla.add_minutes(at(start), minutes) == at(due)
    assert round(sla.minutes_between(at(start), at(due))) == minutes
    assert round(sla.minutes_between(at(due), at(start))) == -minutes


def test_clock_change_does_not_move_opening_hours():
    # US clocks go forward on Sunday 14 March 2027.
    assert sla.add_minutes(at("2027-03-13 12:30"), 60) == at("2027-03-15 08:30")


def test_the_clock_follows_the_conversation(client, visitor):
    visitor.say("I need a human")
    tid = visitor.ticket()["id"]
    assert visitor.ticket()["sla"]["phase"] == "first_reply"
    client.post(f"/api/tickets/{tid}/reply", json={"content": "Hello"})
    assert visitor.ticket()["sla"]["phase"] == "resolve"
    visitor.say("Are you still there?")
    assert visitor.ticket()["sla"]["phase"] == "next_reply"


def person(id, skills=("billing",), capacity=5, status="available"):
    return {"id": id, "name": f"P{id}", "skills": list(skills), "capacity": capacity, "status": status}


def test_ranking_skill_then_load_then_idle_time():
    ticket = {"category": "billing", "priority": "normal"}
    people = [person(1, ("shipping",)), person(2), person(3), person(4, status="away"), person(5, capacity=2)]
    ranked = rank(ticket, people, {2: 3, 3: 1, 5: 2}, {})
    assert [r["staff_id"] for r in ranked[:3]] == [3, 2, 1]
    assert {r["staff_id"]: r["why"] for r in ranked if not r["fits"]} == {4: "Away", 5: "Full, 2 of 2"}
    tie = rank(ticket, [person(1), person(2)], {}, {1: "2026-12-02", 2: "2026-12-01"})
    assert tie[0]["staff_id"] == 2


def test_new_tickets_go_to_someone_with_the_skill(client, visitor):
    visitor.say("I was charged twice for order FW-10239")
    t = visitor.ticket()
    assert t["assignee"] == "Luis Ortega" and t["status"] == "open"
    assert t["routing"]["considered"][0]["why"].startswith("Has the skill")


def test_full_team_queues_and_the_queue_empties_by_due_time(client):
    store = client.app.state.store
    store.execute("UPDATE staff SET capacity = 1")
    chats = [Customer(client) for _ in range(6)]
    for c in chats:
        c.say("I need a human")
    rows = client.get("/api/tickets").json()
    queued = [t for t in rows if not t["assignee"]]
    # A plain request only goes to people who have the skill; the rest waits.
    assert len(queued) == 4
    urgent = max(queued, key=lambda t: t["id"])
    client.patch(f"/api/tickets/{urgent['id']}", json={"priority": "high"})
    done = next(t for t in rows if t["assignee"])
    store.execute("UPDATE staff SET capacity = 2")
    client.patch(f"/api/tickets/{done['id']}", json={"status": "resolved"})
    after = {t["id"]: t for t in client.get("/api/tickets").json()}
    assert after[urgent["id"]]["assignee"]


def test_going_away_hands_back_only_unanswered_tickets(client):
    a, b = Customer(client), Customer(client)
    for c in (a, b):
        c.say("I was charged twice for order FW-10239")
    luis = [t for t in client.get("/api/tickets").json() if t["assignee"] == "Luis Ortega"]
    assert len(luis) == 2
    sign_in(client, "Luis")
    client.post(f"/api/tickets/{luis[0]['id']}/reply", json={"content": "On it"})
    assert client.post("/api/me/availability", json={"status": "away"}).json()["returned"] == 1
    after = {t["id"]: t["assignee"] for t in client.get("/api/tickets").json()}
    assert after[luis[0]["id"]] == "Luis Ortega" and after[luis[1]["id"]] != "Luis Ortega"


def test_a_second_reply_written_blind_is_a_conflict(client, visitor):
    visitor.say("I need a human")
    t = visitor.ticket()
    url, seen = f"/api/tickets/{t['id']}/reply", t["last_message_id"]
    sign_in(client, "Luis")
    assert client.post(url, json={"content": "Hi, Luis here", "last_message_id": seen}).status_code == 200
    sign_in(client, "Maya")
    clash = client.post(url, json={"content": "Hi, Maya here", "last_message_id": seen})
    assert clash.status_code == 409 and "Luis" in clash.json()["detail"]
    assert sum(m["role"] == "agent" for m in visitor.get("messages").json()["messages"]) == 1


def test_agents_see_who_else_has_the_ticket_open(client, visitor):
    visitor.say("I need a human")
    url = f"/api/tickets/{visitor.ticket()['id']}/presence"
    assert client.post(url, json={"typing": True}).json() == []
    sign_in(client, "Luis")
    seen = client.post(url, json={}).json()
    assert [(p["name"], p["typing"]) for p in seen] == [("Maya Lindqvist", True)]
    client.app.state.store.execute("UPDATE presence SET seen_at = '2020-01-01T00:00:00+00:00'")
    assert client.post(url, json={}).json() == []


def test_bulk_is_all_or_nothing(client):
    for _ in range(3):
        Customer(client).say("I need a human")
    ids = [t["id"] for t in client.get("/api/tickets").json()]
    assert client.post("/api/tickets/bulk", json={"ids": [*ids, 999], "status": "resolved"}).status_code == 404
    assert all(t["status"] == "open" for t in client.get("/api/tickets").json())
    assert client.post("/api/tickets/bulk", json={"ids": ids, "status": "resolved"}).json() == {"changed": 3}


def test_resolve_can_be_undone(client, visitor):
    visitor.say("I need a human")
    url = f"/api/tickets/{visitor.ticket()['id']}"
    client.patch(url, json={"status": "resolved"})
    assert client.post(url + "/reply", json={"content": "Late"}).status_code == 409
    client.patch(url, json={"status": "in_progress"})
    assert visitor.ticket()["resolved_at"] is None
    assert visitor.get("messages").json()["status"] == "escalated"


def test_customers_never_see_staff_details(client, visitor):
    body = visitor.say("I want to talk to a person")
    client.post(f"/api/tickets/{visitor.ticket()['id']}/reply", json={"content": "Hello"})
    seen = json.dumps(body) + visitor.get("messages").text
    for private in ("Lindqvist", "Ortega", "considered", "confidence", "Customer requested"):
        assert private not in seen


def test_draft_is_grounded_and_not_sent(client, visitor):
    visitor.say("I need a human")
    visitor.say("How long do refunds take?")
    draft = client.post(f"/api/tickets/{visitor.ticket()['id']}/draft").json()
    assert "3 business days" in draft["content"] and draft["sources"] == ["Refund timing"]
    assert all(m["role"] != "agent" for m in visitor.get("messages").json()["messages"])


def test_demo_data_opens_with_a_working_queue(settings):
    from fastapi.testclient import TestClient

    from app.main import create_app
    with TestClient(create_app(settings.model_copy(update={"seed_demo_data": True}))) as c:
        sign_in(c)
        rows = [t for t in c.get("/api/tickets").json() if t["status"] != "resolved"]
        assert len(rows) >= 10
        jordan = next(t for t in rows if t["customer_name"] == "Jordan Lee")
        ctx = c.get(f"/api/tickets/{jordan['id']}/context").json()
        assert ctx["verified"] and ctx["actions"][0]["state"] == "pending"
        assert c.get("/api/conversations", params={"q": "100%_"}).json() == []
        assert c.get("/api/conversations", params={"q": "Iceland"}).json()[0]["customer_name"] == "Noor Haddad"
