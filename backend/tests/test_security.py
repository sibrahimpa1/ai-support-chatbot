"""Each test here pins a hole that existed, or a boundary the README relies on."""

import re
import sqlite3
import threading

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.engine import SupportEngine
from app.main import create_app
from app.providers import GenerationResult
from app.security import RateLimiter, check_password, hash_password
from app.store import Conflict, Store
from tests.conftest import Customer, sign_in

PUBLIC = {
    ("GET", "/api/health"), ("GET", "/api/ready"), ("GET", "/api/auth/me"),
    ("POST", "/api/auth/sign-in"), ("POST", "/api/auth/demo"), ("POST", "/api/auth/sign-out"),
    ("POST", "/api/chat"),
}


def api_routes(app):
    for route in app.routes:
        for method in getattr(route, "methods", None) or ():
            if route.path.startswith("/api/") and method != "HEAD":
                yield method, route.path


def test_every_endpoint_needs_a_session_or_the_conversation_token(settings):
    app = create_app(settings)
    with TestClient(app) as anonymous:
        checked = 0
        for method, path in api_routes(app):
            if (method, path) in PUBLIC:
                continue
            url = re.sub(r"\{\w+\}", "1", path)
            status = anonymous.request(method, url, json={}).status_code
            # 404 is the customer endpoints' answer to a missing token.
            assert status == 401 or (status in (404, 422) and "/conversations/" in path), (method, path, status)
            checked += 1
        assert checked > 8


def test_one_customer_cannot_read_or_write_anothers_chat(client):
    alice, mallory = Customer(client), Customer(client)
    alice.say("What are your store hours?")
    mallory.say("Hi")
    mallory.id = alice.id
    assert mallory.get("messages").status_code == 404
    assert mallory.post("escalate").status_code == 404
    res = client.post("/api/chat", headers=mallory.headers,
                      json={"message": "hello", "conversation_id": alice.id})
    assert res.status_code == 404
    assert len(alice.get("messages").json()["messages"]) == 2


def test_order_number_alone_reveals_only_the_status(visitor):
    body = visitor.say("Where is my order FW-10234?")
    assert "Shipped" in body["reply"]["content"]
    for private in ("Tent", "1Z999AA10123456784", "UPS"):
        assert private not in str(body)


def test_internal_notes_and_tokens_never_reach_the_customer(client, visitor):
    visitor.say("I need a human")
    client.app.state.store.add_message(visitor.id, "note", "Customer seems to be reselling")
    assert "reselling" not in visitor.get("messages").text
    staff_view = client.get(f"/api/conversations/{visitor.id}")
    assert "reselling" in staff_view.text and "token_hash" not in staff_view.text


def test_cross_site_write_is_refused(client, visitor):
    visitor.say("I need a human")
    ticket = visitor.ticket()
    url = f"/api/tickets/{ticket['id']}"
    evil = client.patch(url, json={"priority": "low"}, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403
    assert client.patch(url, json={"priority": "low"},
                        headers={"Origin": "http://testserver"}).status_code == 200


def test_demo_sign_in_is_off_outside_demo_mode(tmp_path):
    settings = Settings(_env_file=None, llm_provider="mock", database_path=tmp_path / "p.db",
                        admin_email="Lead@fernway.example", admin_password="correct horse")
    with TestClient(create_app(settings)) as c:
        assert c.get("/api/auth/me").json() == {"staff": None, "demo": False, "demo_staff": []}
        assert c.post("/api/auth/demo", json={"staff_id": 1}).status_code == 404
        assert "/api/chat" not in c.get("/openapi.json").text
        wrong = {"email": "lead@fernway.example", "password": "nope"}
        unknown = {"email": "nobody@fernway.example", "password": "nope"}
        assert c.post("/api/auth/sign-in", json=wrong).json() == c.post("/api/auth/sign-in", json=unknown).json()
        ok = c.post("/api/auth/sign-in", json={**wrong, "password": "correct horse"})
        assert ok.status_code == 200 and "password" not in ok.text
        cookie = ok.headers["set-cookie"]
        assert "HttpOnly" in cookie and "SameSite=strict" in cookie
        assert c.get("/api/tickets").status_code == 200
        c.post("/api/auth/sign-out")
        assert c.get("/api/tickets").status_code == 401


def test_password_guessing_is_throttled(client):
    guess = {"email": "maya@fernway.example", "password": "x"}
    codes = [client.post("/api/auth/sign-in", json=guess).status_code for _ in range(9)]
    assert codes[:8] == [401] * 8 and codes[8] == 429


def test_chat_is_rate_limited(client, visitor):
    visitor.say("Hi")
    codes = [client.post("/api/chat", headers=visitor.headers,
                         json={"message": "Hi", "conversation_id": visitor.id}).status_code
             for _ in range(21)]
    assert codes[-1] == 429


def test_rate_limiter_window_slides_and_memory_is_bounded():
    limiter = RateLimiter(max_keys=3)
    assert [limiter.retry_after("a", 2, 10, now=t) for t in (0, 1)] == [0, 0]
    assert limiter.retry_after("a", 2, 10, now=2) > 0
    assert limiter.retry_after("a", 2, 10, now=11) == 0
    for key in "bcdef":
        limiter.retry_after(key, 2, 10, now=12)
    assert len(limiter._hits) == 3


def test_oversized_bodies_are_refused_even_without_a_length(client):
    big = b'{"message": "' + b"a" * 70_000 + b'"}'
    assert client.post("/api/chat", content=big).status_code == 413
    assert client.post("/api/chat", content=iter([big[:40_000], big[40_000:]])).status_code == 413


def test_security_headers_and_framing(client):
    page = client.get("/api/health").headers
    assert "frame-ancestors 'none'" in page["content-security-policy"]
    assert page["x-frame-options"] == "DENY" and page["x-content-type-options"] == "nosniff"
    widget = client.get("/widget").headers
    assert "frame-ancestors 'self'" in widget["content-security-policy"]
    assert "x-frame-options" not in widget


def test_a_retried_message_is_answered_once(client, visitor):
    visitor.say("Hi")
    first = visitor.say("I need a human", client_id="retry-0001")
    second = visitor.say("I need a human", client_id="retry-0001")
    assert second["reply"]["id"] == first["reply"]["id"]
    assert len(client.get("/api/tickets").json()) == 1


def test_simultaneous_messages_open_one_ticket(client, visitor):
    visitor.say("Hi")
    engine = client.app.state.engine
    threads = [threading.Thread(target=engine.handle_message, args=("I need a human", visitor.id))
               for _ in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(client.get("/api/tickets").json()) == 1


def test_bot_answer_is_dropped_when_a_person_took_over_meanwhile(settings):
    class SlowProvider:
        name = "slow"

        def generate(self, request):
            engine.escalate_manually(conv["id"])
            return GenerationResult(answer="Late answer", intent="shipping", confidence=0.9)

    store = Store(":memory:")
    engine = SupportEngine(settings, store, SlowProvider())
    conv = store.create_conversation("Guest")
    res = engine.handle_message("How long does shipping take?", conv["id"])
    assert res["reply"] is None and res["escalated"]
    assert all(m["content"] != "Late answer" for m in store.get_messages(conv["id"]))


def test_resolving_twice_tells_the_customer_once(client, visitor):
    visitor.say("I need a human")
    ticket = visitor.ticket()
    for _ in range(2):
        client.patch(f"/api/tickets/{ticket['id']}", json={"status": "resolved"})
    messages = visitor.get("messages").json()["messages"]
    assert sum(m["role"] == "system" for m in messages) == 1
    # Writing again reopens the chat instead of talking to a closed one.
    visitor.say("How long do refunds take?")
    assert visitor.get("messages").json()["status"] == "bot_active"


def test_stale_ticket_update_is_a_conflict(client, visitor):
    visitor.say("I need a human")
    ticket = visitor.ticket()
    url = f"/api/tickets/{ticket['id']}"
    assert client.patch(url, json={"priority": "high", "version": ticket["version"]}).status_code == 200
    assert client.patch(url, json={"priority": "low", "version": ticket["version"]}).status_code == 409
    assert client.get("/api/tickets").json()[0]["priority"] == "high"


def test_replies_are_signed_with_the_session_not_the_request(client, visitor):
    visitor.say("I need a human")
    ticket = visitor.ticket()
    sign_in(client, "Luis")
    sent = client.post(f"/api/tickets/{ticket['id']}/reply",
                       json={"content": "Hello", "agent": "Maya Lindqvist"}).json()
    assert sent["author"] == "Luis Ortega"


def test_transactions_roll_back_as_a_unit():
    store = Store(":memory:")
    with pytest.raises(Conflict), store.tx():
        store.create_conversation("Guest")
        with store.tx():
            store.create_conversation("Guest")
        raise Conflict("stop")
    assert store.count_conversations() == 0


def test_first_release_database_is_upgraded_in_place(tmp_path):
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    old.executescript("""
        CREATE TABLE conversations (id TEXT PRIMARY KEY, customer_name TEXT NOT NULL, customer_email TEXT,
            status TEXT NOT NULL DEFAULT 'bot_active', intent TEXT, csat INTEGER,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        INSERT INTO conversations (id, customer_name, created_at, updated_at)
            VALUES ('abc', 'Alex', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');""")
    old.close()
    store = Store(path)
    assert store.get_conversation("abc")["customer_name"] == "Alex"
    # Chats from before tokens existed cannot be opened by guessing their id.
    assert store.customer_conversation("abc", None) is None
    assert store.customer_conversation("abc", "") is None


def test_password_hashing():
    stored = hash_password("s3cret")
    assert check_password("s3cret", stored) and not check_password("other", stored)
    assert not check_password("s3cret", None) and stored != hash_password("s3cret")
