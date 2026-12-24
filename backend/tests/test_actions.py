"""Identity check and order actions, end to end over HTTP and at the policy level."""

import threading
from datetime import timedelta

import pytest

from app.policy import Limits, evaluate
from app.store import iso, utcnow
from tests.conftest import sign_in


def verify(visitor, order_id, email):
    if visitor.id is None:
        visitor.say("Hi")
    started = visitor.post("verify", {"order_id": order_id, "email": email}).json()
    res = visitor.post("verify/confirm", {"verification_id": started["verification_id"],
                                          "code": started["demo_code"] or "000000"})
    return res


def act(visitor, order_id, kind, **params):
    quote = visitor.post("actions", {"order_id": order_id, "kind": kind, **params})
    if quote.status_code != 200:
        return quote
    return visitor.post(f"actions/{quote.json()['id']}/confirm")


def order(client, order_id):
    return client.app.state.engine.orders.get(order_id)


def test_orders_stay_closed_until_the_code_is_entered(visitor):
    visitor.say("Hi")
    assert visitor.get("orders").status_code == 403
    assert act(visitor, "FW-10235", "cancel_order").status_code == 422
    assert verify(visitor, "FW-10235", "Sam@Example.com").status_code == 200
    orders = visitor.get("orders").json()
    assert [o["id"] for o in orders] == ["FW-10235"]
    # Only this customer's orders are reachable, whatever id is sent.
    assert act(visitor, "FW-10236", "refund", reason="damaged", items=[0]).status_code == 422
    # And the assistant can now talk about the details.
    assert "Summit Rain Jacket" in visitor.say("Where is my order FW-10235?")["reply"]["content"]


def test_a_wrong_email_looks_exactly_like_a_right_one(client, visitor):
    visitor.say("Hi")
    right = visitor.post("verify", {"order_id": "FW-10235", "email": "sam@example.com"}).json()
    wrong = visitor.post("verify", {"order_id": "FW-10235", "email": "sad@example.com"}).json()
    right.pop("demo_code"), wrong.pop("demo_code")
    assert right.keys() == wrong.keys() and right["sent_to"] == wrong["sent_to"]
    sent = client.app.state.store.query("SELECT to_email FROM outbox")
    assert [m["to_email"] for m in sent] == ["sam@example.com"]


def test_codes_expire_after_five_guesses_and_work_once(client, visitor):
    visitor.say("Hi")
    v = visitor.post("verify", {"order_id": "FW-10235", "email": "sam@example.com"}).json()
    wrong = f"{(int(v['demo_code']) + 1) % 10**6:06d}"
    for left in (4, 3, 2, 1, 0):
        res = visitor.post("verify/confirm", {"verification_id": v["verification_id"], "code": wrong})
        assert res.status_code == 422
        assert f"{left} t" in res.json()["detail"] or left == 0
    late = visitor.post("verify/confirm", {"verification_id": v["verification_id"], "code": v["demo_code"]})
    assert late.status_code == 422 and visitor.get("orders").status_code == 403


def test_codes_expire_with_time(client, visitor):
    visitor.say("Hi")
    v = visitor.post("verify", {"order_id": "FW-10235", "email": "sam@example.com"}).json()
    issued = utcnow() - timedelta(minutes=v["expires_minutes"] + 1)
    client.app.state.store.execute("UPDATE verifications SET created_at = ?", (iso(issued),))
    late = visitor.post("verify/confirm", {"verification_id": v["verification_id"], "code": v["demo_code"]})
    assert late.status_code == 422 and visitor.get("orders").status_code == 403


def test_a_code_cannot_be_used_from_another_chat(client, visitor):
    from tests.conftest import Customer
    visitor.say("Hi")
    v = visitor.post("verify", {"order_id": "FW-10235", "email": "sam@example.com"}).json()
    other = Customer(client)
    other.say("Hi")
    assert other.post("verify/confirm", {"verification_id": v["verification_id"],
                                         "code": v["demo_code"]}).status_code == 422


def test_codes_per_order_are_limited(client):
    from tests.conftest import Customer
    codes = []
    for _ in range(6):
        c = Customer(client)
        c.say("Hi")
        codes.append(c.post("verify", {"order_id": "FW-10235", "email": "sam@example.com"}).status_code)
    assert codes == [200] * 5 + [422]


def test_verification_wears_off(client, visitor):
    verify(visitor, "FW-10235", "sam@example.com")
    client.app.state.store.update_conversation(visitor.id, verified_until=iso(utcnow() - timedelta(seconds=1)))
    assert visitor.get("orders").status_code == 403


def test_duplicate_charge_is_refunded_without_a_person(client, visitor):
    verify(visitor, "FW-10239", "morgan@example.com")
    done = act(visitor, "FW-10239", "refund", reason="duplicate_charge").json()
    assert done["state"] == "executed" and done["amount"] == 4800
    assert order(client, "FW-10239")["refunded"] == 4800
    again = act(visitor, "FW-10239", "refund", reason="duplicate_charge")
    assert again.status_code == 422
    assert order(client, "FW-10239")["refunded"] == 4800


def test_an_item_is_refunded_once_even_if_money_is_left_on_the_order(client, visitor):
    verify(visitor, "FW-10241", "alex@example.com")
    assert act(visitor, "FW-10241", "refund", reason="damaged", items=[1]).json()["state"] == "executed"
    assert act(visitor, "FW-10241", "refund", reason="missing", items=[1]).status_code == 422
    assert order(client, "FW-10241")["refunded"] == 5200


def test_large_refund_waits_for_a_person(client, visitor):
    verify(visitor, "FW-10236", "jordan@example.com")
    waiting = act(visitor, "FW-10236", "refund", reason="damaged", items=[0]).json()
    assert waiting["state"] == "pending" and waiting["amount"] == 17900
    assert order(client, "FW-10236")["refunded"] == 0
    ticket = visitor.ticket()
    assert ticket["reason"] == "Refund needs approval" and ticket["priority"] == "high"
    # The waiting money cannot be claimed a second time.
    assert act(visitor, "FW-10236", "refund", reason="damaged", items=[0]).status_code == 422

    sign_in(client, "Luis")
    done = client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": True})
    assert done.json()["state"] == "executed" and done.json()["decided_by"] == "Luis Ortega"
    assert order(client, "FW-10236")["refunded"] == 17900
    assert client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": False}).status_code == 409


def test_amount_above_the_agent_limit_needs_a_lead(client, visitor):
    verify(visitor, "FW-10240", "avery@example.com")
    waiting = act(visitor, "FW-10240", "refund", reason="damaged", items=[0]).json()
    assert waiting["amount"] == 22900
    sign_in(client, "Luis")
    res = client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": True})
    assert res.status_code == 422 and "lead" in res.json()["detail"]
    sign_in(client, "Maya")
    assert client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": True}).status_code == 200


def test_agents_cannot_approve_their_own_request(client, visitor):
    visitor.say("I need a human")
    ticket = visitor.ticket()
    sign_in(client, "Luis")
    url = f"/api/tickets/{ticket['id']}/actions"
    body = {"order_id": "FW-10234", "kind": "refund", "reason": "goodwill", "amount": 25000}
    preview = client.post(url + "?dry_run=true", json=body).json()
    assert preview["outcome"] == "approval" and preview["approver"] == "lead"
    waiting = client.post(url, json=body).json()
    assert waiting["state"] == "pending"
    assert client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": True}).status_code == 422
    sign_in(client, "Maya")
    assert client.post(f"/api/actions/{waiting['id']}/decision", json={"approve": True}).status_code == 200


def test_staff_need_the_customers_code_to_change_an_address(client, visitor):
    visitor.say("I need a human")
    url = f"/api/tickets/{visitor.ticket()['id']}/actions"
    body = {"order_id": "FW-10235", "kind": "change_address",
            "address": {"line1": "1 New Road", "city": "Salem", "region": "OR", "postcode": "97301"}}
    refused = client.post(url, json=body)
    assert refused.status_code == 422 and "not verified" in refused.json()["detail"]
    verify(visitor, "FW-10235", "sam@example.com")
    assert client.post(url, json=body).json()["state"] == "executed"
    assert order(client, "FW-10235")["address"]["city"] == "Salem"


def test_cancel_and_undo(client, visitor):
    verify(visitor, "FW-10235", "sam@example.com")
    done = act(visitor, "FW-10235", "cancel_order").json()
    assert order(client, "FW-10235")["status"] == "Cancelled"
    assert act(visitor, "FW-10235", "cancel_order").status_code == 422
    undone = client.post(f"/api/actions/{done['id']}/reverse").json()
    assert undone["state"] == "reversed"
    back = order(client, "FW-10235")
    assert back["status"] == "Processing" and back["refunded"] == 0
    assert client.post(f"/api/actions/{done['id']}/reverse").status_code == 422


def test_an_older_change_cannot_be_undone_over_a_newer_one(client, visitor):
    verify(visitor, "FW-10235", "sam@example.com")
    address = {"line1": "1 New Road", "city": "Salem", "region": "OR", "postcode": "97301"}
    first = act(visitor, "FW-10235", "change_address", address=address).json()
    act(visitor, "FW-10235", "cancel_order")
    assert client.post(f"/api/actions/{first['id']}/reverse").status_code == 422


def test_confirming_the_same_quote_many_times_pays_once(client, visitor):
    verify(visitor, "FW-10239", "morgan@example.com")
    quote = visitor.post("actions", {"order_id": "FW-10239", "kind": "refund", "reason": "duplicate_charge"}).json()
    engine = client.app.state.engine
    conv = client.app.state.store.get_conversation(visitor.id)
    threads = [threading.Thread(target=engine.confirm_action, args=(conv, quote["id"])) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert order(client, "FW-10239")["refunded"] == 4800
    assert len(engine.actions.for_conversation(visitor.id)) == 1


def test_two_open_quotes_cannot_pass_the_limit_together(client, visitor):
    """Each quote alone fits the 30 day budget; policy is checked again on confirm."""
    client.app.state.engine.actions.set_limits(Limits(auto_refund=7500, auto_refund_30d=10000))
    verify(visitor, "FW-10241", "alex@example.com")
    quotes = [visitor.post("actions", {"order_id": "FW-10241", "kind": "refund", "reason": "damaged",
                                       "items": [i]}).json() for i in (0, 1)]
    states = [visitor.post(f"actions/{q['id']}/confirm").json()["state"] for q in quotes]
    assert states == ["executed", "pending"]


def test_a_stale_quote_expires(client, visitor):
    verify(visitor, "FW-10239", "morgan@example.com")
    quote = visitor.post("actions", {"order_id": "FW-10239", "kind": "refund", "reason": "duplicate_charge"}).json()
    client.app.state.store.execute("UPDATE actions SET created_at = ?", (iso(utcnow() - timedelta(minutes=11)),))
    assert visitor.post(f"actions/{quote['id']}/confirm").status_code == 422
    assert order(client, "FW-10239")["refunded"] == 0


def test_customers_cannot_ask_for_goodwill_or_set_an_amount(visitor):
    verify(visitor, "FW-10236", "jordan@example.com")
    assert act(visitor, "FW-10236", "refund", reason="goodwill", amount=100).status_code == 422
    waiting = act(visitor, "FW-10236", "refund", reason="damaged", items=[0], amount=1)
    assert waiting.json()["amount"] == 17900


def test_only_leads_change_limits(client):
    limits = client.get("/api/settings/limits").json()
    sign_in(client, "Luis")
    assert client.put("/api/settings/limits", json=limits).status_code == 403
    assert client.get("/api/audit").status_code == 403
    sign_in(client, "Maya")
    assert client.put("/api/settings/limits", json=limits | {"auto_refund": 5000}).status_code == 200
    assert client.get("/api/settings/limits").json()["auto_refund"] == 5000
    assert "auto_refund: 7500 to 5000" in client.get("/api/audit").json()[0]["detail"]


BASE = {
    "id": "FW-1", "status": "Delivered", "paid": 10000, "total": 10000, "refunded": 0, "payments": [10000],
    "items": [{"name": "A", "price": 6000}, {"name": "B", "price": 4000}], "address": {"line1": "x"},
    "address_changed_at": None, "rewards": 0,
}


def days_ago(n):
    return iso(utcnow() - timedelta(days=n))


@pytest.mark.parametrize("delivered, rewards, params, outcome", [
    (5, 0, {"reason": "damaged", "items": [0]}, "auto"),
    (5, 0, {"reason": "damaged", "items": [0, 1]}, "approval"),
    (5, 0, {"reason": "damaged", "items": []}, "denied"),
    (5, 0, {"reason": "damaged", "items": [7]}, "denied"),
    (5, 0, {"reason": "damaged", "items": [-1]}, "denied"),
    (70, 0, {"reason": "damaged", "items": [0]}, "denied"),
    (70, 1, {"reason": "damaged", "items": [0]}, "auto"),
    (5, 0, {"reason": "duplicate_charge"}, "denied"),
])
def test_refund_policy(delivered, rewards, params, outcome):
    order = BASE | {"placed_at": days_ago(delivered + 4), "delivered_at": days_ago(delivered), "rewards": rewards}
    d = evaluate("refund", order, params, limits=Limits(), now=utcnow(), verified=True)
    assert d.outcome == outcome, d.rules


def test_refund_after_an_address_change_goes_to_a_person():
    order = BASE | {"placed_at": days_ago(9), "delivered_at": days_ago(5), "address_changed_at": days_ago(8)}
    d = evaluate("refund", order, {"reason": "damaged", "items": [1]}, limits=Limits(), now=utcnow(), verified=True)
    assert d.outcome == "approval"
