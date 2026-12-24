"""From a question the bot got wrong to a published article, without breaking other answers."""

import json

import pytest

from app.knowledge import without_private_data
from app.main import create_app
from fastapi.testclient import TestClient
from tests.conftest import Customer, sign_in

RENTAL = ("Do you rent kayaks?", "can I rent a kayak for the weekend", "kayak rental prices")
ANSWER = "We rent kayaks at the Denver store from May to September for $45 a day, paddle and vest included."


def ask_and_answer(client, questions=RENTAL, answer=ANSWER, name="Sam Rivera"):
    for q in questions:
        c = Customer(client)
        body = c.say(q, customer_name=name)
        if not body["escalated"]:
            assert c.post("feedback", {"helpful": False}).status_code == 200
            c.post("escalate")
        client.post(f"/api/tickets/{c.ticket()['id']}/reply", json={"content": answer})


def article(**extra):
    return {"source": "About Fernway & Contact", "title": "Kayak rental", "text": ANSWER, **extra}


def test_private_data_never_reaches_an_article():
    text = "Hi Sam, I refunded FW-10235 for Rivera. Write to sam@example.com or +1 (303) 555-0142, box 1Z999AA10123456784."
    clean = without_private_data(text, "Sam Rivera")
    for secret in ("Sam", "Rivera", "10235", "sam@", "555", "1Z999"):
        assert secret not in clean
    assert clean.startswith("I refunded [order]")
    assert without_private_data("Orders over $75 ship free in 3-5 days.") == "Orders over $75 ship free in 3-5 days."


def test_unanswered_questions_become_one_gap_with_a_draft_from_the_team(client):
    ask_and_answer(client, answer="Hi Sam, " + ANSWER)
    gap, = client.get("/api/gaps").json()
    assert (gap["chats"], gap["unsolved"]) == (3, 3)
    draft = client.get(f"/api/gaps/{gap['key']}").json()["draft"]
    assert draft["text"] == ANSWER
    assert draft["title"] == "Do you rent kayaks?"


def test_good_answers_are_not_gaps(client):
    for q in ("Do you ship to Canada?", "can you ship to canada", "shipping to Canada possible?"):
        Customer(client).say(q)
    assert client.get("/api/gaps").json() == []


def test_publishing_answers_the_next_customer_and_closes_the_gap(client, visitor):
    ask_and_answer(client)
    body = article(questions=list(RENTAL))
    check = client.post("/api/articles/check", json=body).json()
    assert check["broken"] == [] and all(t["answered"] for t in check["targets"])
    assert client.post("/api/articles", json=body).status_code == 200

    answer = visitor.say("Do you rent kayaks?")
    assert not answer["escalated"]
    assert "$45 a day" in answer["reply"]["content"]
    assert answer["reply"]["sources"] == ["Kayak rental"]
    assert client.get("/api/gaps").json() == []


def test_an_article_that_steals_answers_is_blocked(client):
    greedy = {"source": "Shipping & Delivery", "title": "International shipping to Canada, the UK and the Netherlands",
              "text": "Do you ship to Canada, post to the Netherlands or deliver to the UK? No, we never ship abroad."}
    check = client.post("/api/articles/check", json=greedy).json()
    assert check["broken"] and check["broken"][0]["after"] == greedy["title"]

    refused = client.post("/api/articles", json=greedy)
    assert refused.status_code == 409 and "worse answer" in refused.json()["detail"]
    assert greedy["title"] not in [a["title"] for a in client.get("/api/knowledge-base").json()]


def test_only_a_lead_with_a_reason_can_publish_anyway(client):
    greedy = {"source": "Shipping & Delivery", "title": "International shipping to Canada, the UK and the Netherlands",
              "text": "Do you ship to Canada, post to the Netherlands or deliver to the UK? No, we never ship abroad."}
    sign_in(client, "Priya")
    assert client.post("/api/articles", json=greedy | {"reason": "New policy"}).status_code == 409
    sign_in(client, "Maya")
    assert client.post("/api/articles", json=greedy | {"reason": "New policy"}).status_code == 200
    entry = client.get("/api/audit").json()[0]
    assert entry["action"] == "article.published" and "New policy" in entry["detail"]


def test_a_published_question_protects_its_article_later(client):
    client.post("/api/articles", json=article(questions=list(RENTAL)))
    rival = article(title="Do you rent kayaks? Kayak rental prices", source="Orders",
                    text="Kayak rental: do you rent kayaks for the weekend? Kayak rental prices are listed in the store.")
    broken = client.post("/api/articles/check", json=rival).json()["broken"]
    assert {b["before"] for b in broken} == {"Kayak rental"}


def test_two_editors_cannot_overwrite_each_other(client):
    old = next(a for a in client.get("/api/knowledge-base").json() if a["title"] == "Gift cards")
    body = {k: old[k] for k in ("id", "source", "title", "version")}
    first = client.post("/api/articles", json=body | {"text": old["text"] + " Gift cards never expire."})
    assert first.status_code == 200 and first.json()["version"] == 2
    second = client.post("/api/articles", json=body | {"text": old["text"] + " Something else entirely."})
    assert second.status_code == 409 and "Maya" in second.json()["detail"]


def test_history_and_restore(client):
    old = next(a for a in client.get("/api/knowledge-base").json() if a["title"] == "Gift cards")
    path = f"/api/articles/{old['id'].replace('#', '%23')}"
    client.post("/api/articles", json=old | {"text": old["text"] + " Gift cards never expire."})
    assert [v["version"] for v in client.get(f"{path}/history").json()] == [2, 1]
    assert client.post(f"{path}/restore", json={"version": 1}).status_code == 200
    now = next(a for a in client.get("/api/knowledge-base").json() if a["id"] == old["id"])
    assert now["text"] == old["text"] and now["version"] == 3
    assert client.post(f"{path}/restore", json={"version": 99}).status_code == 404


def test_removing_an_article_customers_rely_on_needs_a_reason(client):
    old = next(a for a in client.get("/api/knowledge-base").json() if a["title"] == "International shipping")
    path = f"/api/articles/{old['id'].replace('#', '%23')}/remove"
    assert client.post(path, json={}).status_code == 409
    assert client.post(path, json={"reason": "We stopped shipping abroad"}).status_code == 200
    assert old["id"] not in [a["id"] for a in client.get("/api/knowledge-base").json()]


def test_published_articles_survive_a_restart(settings):
    with TestClient(create_app(settings)) as c:
        sign_in(c)
        c.post("/api/articles", json=article())
    with TestClient(create_app(settings)) as c:
        assert "$45 a day" in Customer(c).say("Do you rent kayaks?")["reply"]["content"]


def test_dismissed_gaps_stay_away_and_can_come_back(client):
    ask_and_answer(client)
    question = client.get("/api/gaps").json()[0]["question"]
    client.post("/api/gaps/dismiss", json={"question": question})
    assert client.get("/api/gaps").json() == []
    client.post("/api/gaps/dismiss", json={"question": question, "dismissed": False})
    assert len(client.get("/api/gaps").json()) == 1


@pytest.mark.parametrize("change", [{"source": "Nope"}, {"title": ""}, {"text": "short"}, {"text": "x" * 4000}])
def test_bad_articles_are_refused(client, change):
    assert client.post("/api/articles", json=article(**change)).status_code == 422


def test_customers_cannot_reach_the_help_center_tools(client):
    client.cookies.clear()
    for method, path in [("get", "gaps"), ("post", "articles"), ("post", "articles/check"), ("get", "incidents")]:
        body = {"json": json.loads("{}")} if method == "post" else {}
        assert getattr(client, method)(f"/api/{path}", **body).status_code == 401
