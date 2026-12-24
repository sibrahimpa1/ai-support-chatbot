"""The support report counts what happened, and only signed-in staff can read it."""

from tests.conftest import Customer


def test_report_separates_bot_from_team(client, visitor):
    visitor.say("What are your store hours?")
    handed = Customer(client)
    handed.say("I want to talk to a person")
    ticket = handed.ticket()
    client.post(f"/api/tickets/{ticket['id']}/reply", json={"content": "Hello"})

    report = client.get("/api/report?days=7").json()
    assert report["now"]["chats"] == 2
    assert report["now"]["solved_by_bot"] == 0.5
    assert report["now"]["on_time"] == 1.0
    assert report["before"]["chats"] == 0
    assert sum(d["bot"] for d in report["daily"]) == sum(d["team"] for d in report["daily"]) == 1
    assert [t["tickets"] for t in report["team"]] == [1]


def test_report_needs_staff_and_a_sane_period(client):
    assert client.get("/api/report?days=9999").status_code == 422
    client.cookies.clear()
    assert client.get("/api/report").status_code == 401


def test_taking_over_a_bot_chat_silences_the_bot(client, visitor):
    visitor.say("What are your store hours?")
    ticket = client.post(f"/api/conversations/{visitor.id}/take-over").json()
    assert ticket["assignee"] == client.get("/api/auth/me").json()["staff"]["name"]
    assert visitor.say("Do you ship to Canada?")["reply"] is None


def test_draft_reads_the_whole_question_not_only_the_last_line(client, visitor):
    visitor.say("How long do I have to return boots I already wore outside?")
    visitor.say("agent please")
    ticket = visitor.ticket()
    draft = client.post(f"/api/tickets/{ticket['id']}/draft").json()
    assert draft["sources"] == ["Used or worn gear"]
