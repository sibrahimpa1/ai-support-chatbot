"""Many customers with one problem: noticed, answered together, closed together."""

import pytest

from app.incidents import chance_of
from app.main import create_app
from fastapi.testclient import TestClient
from tests.conftest import Customer, sign_in

OUTAGE = ("Checkout keeps saying payment failed", "payment failed at checkout three times",
          "payment error at checkout, my card is fine", "checkout payment error again",
          "why does checkout say payment failed")


def flood(client, texts=OUTAGE):
    people = [Customer(client) for _ in texts]
    for person, text in zip(people, texts):
        person.say(text)
    client.app.state.engine.incidents.scan(force=True)
    return people


def the_incident(client):
    found = client.get("/api/incidents").json()
    assert len(found) == 1
    return found[0]


@pytest.mark.parametrize("count, expected, rare", [(5, 0.1, True), (4, 0.05, True), (5, 3.0, False), (1, 0.1, False)])
def test_a_spike_is_measured_against_the_usual_rate(count, expected, rare):
    assert (chance_of(count, expected) < 1e-4) is rare


def test_a_sudden_wave_of_one_problem_is_suggested(client):
    flood(client)
    incident = the_incident(client)
    assert incident["status"] == "suggested"
    assert len(incident["chats"]) == len(OUTAGE)


def test_unrelated_questions_are_not_an_incident(client):
    flood(client, ("Do you ship to Canada?", "I forgot my password", "Is the tent waterproof?",
                   "How do gift cards work?", "What are your store hours?"))
    assert client.get("/api/incidents").json() == []


def test_nothing_is_sent_before_a_lead_decides(client):
    people = flood(client)
    assert all(m["author"] is None for p in people for m in p.get("messages").json()["messages"])
    incident = the_incident(client)
    sign_in(client, "Priya")
    body = {"title": "Payments", "reply": "We are on it."}
    assert client.post(f"/api/incidents/{incident['id']}/open", json=body).status_code == 403


def test_opening_tells_waiting_customers_once_and_answers_new_ones(client, visitor):
    people = flood(client)
    path = f"/api/incidents/{the_incident(client)['id']}"
    body = {"title": "Payments fail at checkout", "reply": "We know, and we are fixing it."}
    assert client.post(f"{path}/open", json=body).status_code == 200
    assert client.post(f"{path}/open", json=body).status_code == 409
    for p in people:
        assert [m["content"] for m in p.get("messages").json()["messages"]].count(body["reply"]) == 1

    first = visitor.say("checkout says payment failed")
    assert first["reply"]["content"] == body["reply"] and not first["escalated"]
    # Asking for a person still works during an incident.
    assert visitor.say("Let me talk to a human")["escalated"]
    # Other questions get their usual answer.
    assert Customer(client).say("Do you ship to Canada?")["reply"]["content"] != body["reply"]


def test_resolving_writes_to_everyone_and_closes_their_tickets(client, visitor):
    people = flood(client)
    path = f"/api/incidents/{the_incident(client)['id']}"
    client.post(f"{path}/open", json={"title": "Payments", "reply": "We are on it."})
    visitor.say("payment failed at checkout")
    done = client.post(f"{path}/resolve", json={"message": "Payments work again.", "close_tickets": True}).json()
    assert done["status"] == "resolved" and done["open_tickets"] == 0
    for p in [*people, visitor]:
        assert "Payments work again." in [m["content"] for m in p.get("messages").json()["messages"]]
    assert client.post(f"{path}/resolve", json={"message": "Again."}).status_code == 409
    # The holding reply is over.
    assert Customer(client).say("payment failed at checkout")["reply"]["content"] != "We are on it."


def test_a_dismissed_spike_does_not_come_back(client):
    flood(client)
    client.post(f"/api/incidents/{the_incident(client)['id']}/dismiss")
    flood(client)
    assert client.get("/api/incidents").json() == []


def test_a_lead_can_report_a_problem_before_customers_do(client, visitor):
    body = {"title": "Payment fails at checkout", "reply": "We are on it."}
    assert client.post("/api/incidents", json=body).json()["status"] == "active"
    assert visitor.say("payment failed at checkout")["reply"]["content"] == "We are on it."


def test_detection_works_without_the_embedding_model(settings):
    settings = settings.model_copy(update={"retrieval_mode": "bm25", "nlu_mode": "rules"})
    with TestClient(create_app(settings)) as c:
        sign_in(c)
        flood(c, ("payment failed at checkout",) * 5)
        assert the_incident(c)["status"] == "suggested"
