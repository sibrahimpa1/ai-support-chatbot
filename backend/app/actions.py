"""Identity checks and order actions: quote, confirm, approve, execute, reverse.

    quoted -> executed                 inside policy
    quoted -> pending -> executed      a person approved
                      -> declined
    quoted -> expired
    executed -> reversed               cancellation or address change, before packing

Policy is evaluated when the action is quoted and again inside the transaction that
executes it, so two quotes can never spend the same refund budget twice.
"""

from __future__ import annotations

import hmac
import json
import secrets
from datetime import timedelta
from typing import Any

from app import policy
from app.orders import OrderBook
from app.policy import APPROVAL, AUTO, DENIED, Decision, Limits, money
from app.store import Conflict, Store, digest, iso, parse, utcnow

SCHEMA = """
CREATE TABLE IF NOT EXISTS verifications (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    order_id TEXT NOT NULL,
    email TEXT,                 -- NULL when the details did not match any order
    asked TEXT,                 -- digest of the address that was typed
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS actions (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    order_id TEXT NOT NULL REFERENCES orders(id),
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    params TEXT NOT NULL,
    amount INTEGER NOT NULL,
    state TEXT NOT NULL,
    decision TEXT NOT NULL,
    requested_by TEXT NOT NULL,          -- 'customer' or a staff name
    requested_by_id INTEGER,
    decided_by TEXT,
    note TEXT,
    before TEXT,                         -- what a reversal restores
    created_at TEXT NOT NULL,
    executed_at TEXT,
    position INTEGER,                    -- the order in which actions were executed
    client_id TEXT                       -- idempotency key of a staff request
);
CREATE INDEX IF NOT EXISTS idx_actions_conv ON actions(conversation_id);
CREATE INDEX IF NOT EXISTS idx_actions_email ON actions(email, state);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""

CODE_MINUTES = 10
CODE_ATTEMPTS = 5
# Per hour, for one order and one typed address: nobody can flood an inbox with codes, and
# wrong guesses by a stranger do not use up the owner's tries.
SENDS_PER_ORDER = 5
VERIFIED_MINUTES = 20
QUOTE_MINUTES = 10

TITLES = {"cancel_order": "Cancel order", "change_address": "Change address", "refund": "Refund"}


class ActionError(RuntimeError):
    """The request is understood but not allowed. The message is safe to show."""


def mask(email: str) -> str:
    name, _, domain = email.partition("@")
    return f"{name[:1]}{'•' * 4}@{domain}"


class Actions:
    def __init__(self, store: Store, orders: OrderBook, demo: bool = False):
        self.store, self.orders, self.demo = store, orders, demo
        store.add_schema(SCHEMA)
        store.add_columns("verifications", {"asked": "TEXT"})
        store.add_columns("actions", {"position": "INTEGER", "client_id": "TEXT"})

    # Limits -----------------------------------------------------------------

    def limits(self) -> Limits:
        row = self.store.one("SELECT value FROM settings WHERE key = 'limits'")
        return Limits(**json.loads(row["value"])) if row else Limits()

    def set_limits(self, limits: Limits) -> None:
        self.store.execute("INSERT INTO settings VALUES ('limits', ?)"
                           " ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                           (json.dumps(limits.__dict__),))

    # Identity ---------------------------------------------------------------

    def verified_email(self, conv: dict[str, Any]) -> str | None:
        until = conv.get("verified_until")
        return conv["verified_email"] if until and parse(until) > utcnow() else None

    def start_verification(self, conv_id: str, order_id: str, email: str) -> dict[str, Any]:
        """Emails a code if order and address belong together. The answer is the same if not."""
        email = email.strip().lower()
        order_id = order_id.strip().upper()
        since = iso(utcnow() - timedelta(hours=1))
        with self.store.tx():
            sent = self.store.one("SELECT COUNT(*) AS n FROM verifications WHERE order_id = ?"
                                  " AND asked = ? AND created_at > ?", (order_id, digest(email), since))["n"]
            if sent >= SENDS_PER_ORDER:
                raise ActionError("Too many codes were requested for this order. Try again in an hour.")
            order = self.orders.get(order_id)
            matches = order is not None and order["email"] == email
            code = f"{secrets.randbelow(10**6):06d}"
            vid = secrets.token_hex(8)
            self.store.execute(
                "INSERT INTO verifications (id, conversation_id, order_id, email, asked, code_hash, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (vid, conv_id, order_id, email if matches else None, digest(email), digest(vid + code),
                 iso(utcnow())),
            )
            if matches:
                self.store.execute("INSERT INTO outbox (to_email, subject, created_at) VALUES (?, ?, ?)",
                                   (email, "Your Fernway support code", iso(utcnow())))
        result = {"verification_id": vid, "sent_to": mask(email), "expires_minutes": CODE_MINUTES}
        # There is no mail server in the demo, so the code is shown on screen instead.
        return result | ({"demo_code": code if matches else None} if self.demo else {})

    def confirm_verification(self, conv_id: str, vid: str, code: str) -> str:
        failure: str | None = None
        with self.store.tx():
            v = self.store.one("SELECT * FROM verifications WHERE id = ? AND conversation_id = ?",
                               (vid, conv_id))
            expired = v is None or v["used"] or v["attempts"] >= CODE_ATTEMPTS or (
                utcnow() - parse(v["created_at"]) > timedelta(minutes=CODE_MINUTES))
            if expired:
                failure = "This code is no longer valid. Request a new one."
            else:
                good = hmac.compare_digest(v["code_hash"], digest(vid + code)) and v["email"]
                self.store.execute("UPDATE verifications SET attempts = attempts + 1, used = ? WHERE id = ?",
                                   (int(bool(good)), vid))
                if not good:
                    left = CODE_ATTEMPTS - v["attempts"] - 1
                    failure = (f"That code does not match. {left} {'try' if left == 1 else 'tries'} left."
                               if left else "This code is no longer valid. Request a new one.")
                else:
                    order = self.orders.get(v["order_id"])
                    self.store.update_conversation(
                        conv_id, verified_email=v["email"], customer_email=v["email"],
                        customer_name=order["customer"],
                        verified_until=iso(utcnow() + timedelta(minutes=VERIFIED_MINUTES)))
                    self.store.add_message(conv_id, "system", "Identity verified.")
                    self.store.log(order["customer"], "identity.verified", v["order_id"])
        # Raised outside the transaction, so the failed attempt stays counted.
        if failure:
            raise ActionError(failure)
        return v["email"]

    # Decisions --------------------------------------------------------------

    def _claimed(self, order_id: str, skip: str | None) -> tuple[frozenset[int], bool]:
        """Items already refunded or under review, and whether the extra charge was."""
        rows = self.store.query("SELECT params FROM actions WHERE order_id = ? AND kind = 'refund'"
                                " AND state IN ('pending', 'executed') AND id != ?", (order_id, skip or ""))
        params = [json.loads(r["params"]) for r in rows]
        items = {i for p in params if p["reason"] in ("damaged", "missing") for i in p["items"]}
        return frozenset(items), any(p["reason"] == "duplicate_charge" for p in params)

    def _committed(self, email: str, order_id: str, skip: str | None = None) -> tuple[int, int]:
        """Refunded to this customer in 30 days, and refunds still waiting on this order."""
        since = iso(utcnow() - timedelta(days=30))
        done = self.store.one(
            "SELECT COALESCE(SUM(amount), 0) AS n FROM actions WHERE email = ? AND kind = 'refund'"
            " AND state = 'executed' AND executed_at > ?", (email, since))["n"]
        waiting = self.store.one(
            "SELECT COALESCE(SUM(amount), 0) AS n FROM actions WHERE order_id = ? AND kind = 'refund'"
            " AND state = 'pending' AND id != ?", (order_id, skip or ""))["n"]
        return done, waiting

    def evaluate(self, conv: dict[str, Any], order: dict[str, Any], kind: str,
                 params: dict[str, Any], actor: str, skip: str | None = None) -> Decision:
        refunded, waiting = self._committed(order["email"], order["id"], skip)
        claimed, duplicate = self._claimed(order["id"], skip)
        return policy.evaluate(
            kind, order, params, limits=self.limits(), now=utcnow(), actor=actor,
            verified=self.verified_email(conv) == order["email"],
            refunded_30d=refunded, pending=waiting, claimed_items=claimed,
            duplicate_claimed=duplicate)

    def options(self, conv: dict[str, Any], order: dict[str, Any], actor: str) -> list[dict[str, Any]]:
        """Which actions this order allows right now, and why not for the rest."""
        claimed, _ = self._claimed(order["id"], None)
        everything = {"items": [i for i in range(len(order["items"])) if i not in claimed] or [0]}
        tries = [
            ("cancel_order", {}),
            ("change_address", {"address": None}),
            ("refund", {"reason": "damaged", **everything}),
            ("refund", {"reason": "duplicate_charge"}),
        ]
        result = []
        for kind, params in tries:
            d = self.evaluate(conv, order, kind, params, actor)
            result.append({"kind": kind, "reason": params.get("reason"),
                           "allowed": d.outcome != DENIED, "why_not": d.refusal})
        return result

    # Requests ---------------------------------------------------------------

    def _get(self, action_id: str) -> dict[str, Any]:
        row = self.store.one("SELECT * FROM actions WHERE id = ?", (action_id,))
        if row is None:
            raise ActionError("This request does not exist")
        for col in ("params", "decision", "before"):
            row[col] = json.loads(row[col]) if row[col] else None
        row["title"] = TITLES[row["kind"]]
        return row

    get = _get

    def for_conversation(self, conv_id: str) -> list[dict[str, Any]]:
        rows = self.store.query("SELECT id FROM actions WHERE conversation_id = ? AND state NOT IN"
                                " ('quoted', 'expired') ORDER BY created_at DESC", (conv_id,))
        return [self._get(r["id"]) for r in rows]

    def sent(self, conv_id: str, staff_id: int, client_id: str) -> dict[str, Any] | None:
        row = self.store.one("SELECT id FROM actions WHERE conversation_id = ? AND requested_by_id = ?"
                             " AND client_id = ?", (conv_id, staff_id, client_id))
        return self._get(row["id"]) if row else None

    def waiting(self, conv_id: str) -> list[dict[str, Any]]:
        """Requests of this chat that a person still has to decide."""
        rows = self.store.query("SELECT id FROM actions WHERE conversation_id = ? AND state = 'pending'"
                                " ORDER BY rowid", (conv_id,))
        return [self._get(r["id"]) for r in rows]

    def waiting_by_chat(self) -> dict[str, int]:
        return {r["conversation_id"]: r["n"] for r in self.store.query(
            "SELECT conversation_id, COUNT(*) AS n FROM actions WHERE state = 'pending' GROUP BY conversation_id")}

    def quote(self, conv: dict[str, Any], order_id: str, kind: str, params: dict[str, Any],
              staff: dict[str, Any] | None = None, client_id: str | None = None) -> dict[str, Any]:
        actor = staff["role"] if staff else "customer"
        order = self.orders.get(order_id)
        if order is None or (staff is None and self.verified_email(conv) != order["email"]):
            raise ActionError("Verify the order first")
        decision = self.evaluate(conv, order, kind, params, actor)
        if decision.outcome == DENIED:
            raise ActionError(decision.refusal or "Not possible for this order")
        action_id = secrets.token_hex(8)
        self.store.execute(
            "INSERT INTO actions (id, conversation_id, order_id, email, kind, params, amount, state,"
            " decision, requested_by, requested_by_id, created_at, client_id)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, 'quoted', ?, ?, ?, ?, ?)",
            (action_id, conv["id"], order_id, order["email"], kind, json.dumps(params), decision.amount,
             json.dumps(decision.as_dict()), staff["name"] if staff else "customer",
             staff["id"] if staff else None, iso(utcnow()), client_id),
        )
        return self._get(action_id)

    def confirm(self, conv: dict[str, Any], action_id: str,
                staff: dict[str, Any] | None = None) -> dict[str, Any]:
        """Runs the action or files it for approval. Confirming twice changes nothing."""
        with self.store.tx():
            action = self._get(action_id)
            if action["conversation_id"] != conv["id"] or action["requested_by_id"] != (staff or {}).get("id"):
                raise ActionError("This request does not exist")
            if action["state"] != "quoted":
                return action
            if utcnow() - parse(action["created_at"]) > timedelta(minutes=QUOTE_MINUTES):
                raise ActionError("This offer expired. Start again.")
            order = self.orders.get(action["order_id"])
            decision = self.evaluate(conv, order, action["kind"], action["params"],
                                     staff["role"] if staff else "customer")
            if decision.outcome == DENIED or decision.amount != action["amount"]:
                raise ActionError(decision.refusal or "The order changed. Start again.")
            if decision.outcome == AUTO:
                return self._execute(action, order, decision, staff["name"] if staff else "policy")
            assert decision.outcome == APPROVAL
            self._save(action_id, state="pending", decision=json.dumps(decision.as_dict()))
            self.store.add_message(
                conv["id"], "system",
                f"{describe(action)} is waiting for approval.", meta={"action_id": action_id})
            self.store.log(action["requested_by"], "action.requested", order["id"], describe(action))
            return self._get(action_id)

    def decide(self, action_id: str, staff: dict[str, Any], approve: bool, note: str = "") -> dict[str, Any]:
        with self.store.tx():
            action = self._get(action_id)
            if action["state"] != "pending":
                raise Conflict(f"Already {action['state']}")
            if action["requested_by_id"] == staff["id"]:
                raise ActionError("Someone else has to approve your own request")
            if action["decision"]["approver"] == "lead" and staff["role"] != "lead":
                raise ActionError("Only a team lead can decide this")
            if not approve:
                self._save(action_id, state="declined", decided_by=staff["name"], note=note)
                self.store.add_message(action["conversation_id"], "system",
                                       f"{describe(action)} was declined." + (f" {note}" if note else ""))
                self.store.log(staff["name"], "action.declined", action["order_id"], describe(action))
                return self._get(action_id)
            order = self.orders.get(action["order_id"])
            # Other refunds may have gone through since the request was made.
            if (staff["role"] != "lead" and action["kind"] == "refund"
                    and order["refunded"] + action["amount"] > self.limits().agent_refund):
                raise ActionError("Only a team lead can decide this")
            conv = self.store.get_conversation(action["conversation_id"])
            # The person decides on limits and timing. Hard facts still have to hold.
            decision = self.evaluate(conv, order, action["kind"], action["params"], "lead", action_id)
            identity = {"Customer identity"}  # was proven when the request was made
            blocked = [r for r in decision.rules if r.blocks and not r.ok and r.label not in identity]
            if blocked or decision.amount != action["amount"]:
                raise ActionError(blocked[0].detail if blocked else "The order changed since the request")
            return self._execute(action, order, None, staff["name"])

    def reverse(self, action_id: str, staff: dict[str, Any]) -> dict[str, Any]:
        with self.store.tx():
            action = self._get(action_id)
            if action["state"] != "executed" or action["before"] is None:
                raise ActionError("This cannot be undone")
            order = self.orders.get(action["order_id"])
            current = "Cancelled" if action["kind"] == "cancel_order" else "Processing"
            later = self.store.one("SELECT 1 FROM actions WHERE order_id = ? AND state = 'executed'"
                                   " AND COALESCE(position, rowid) >"
                                   " (SELECT COALESCE(position, rowid) FROM actions WHERE id = ?)",
                                   (order["id"], action_id))
            if order["status"] != current or later:
                raise ActionError("The order moved on, so this cannot be undone")
            self.orders.update(order, **action["before"])
            self._save(action_id, state="reversed", decided_by=staff["name"])
            self.store.add_message(action["conversation_id"], "system", f"{describe(action)} was undone.")
            self.store.log(staff["name"], "action.reversed", order["id"], describe(action))
            return self._get(action_id)

    def _save(self, action_id: str, **fields: Any) -> None:
        cols = ", ".join(f"{k} = ?" for k in fields)
        self.store.execute(f"UPDATE actions SET {cols} WHERE id = ?", (*fields.values(), action_id))

    def _execute(self, action: dict[str, Any], order: dict[str, Any], decision: Decision | None,
                 by: str) -> dict[str, Any]:
        before = None
        if action["kind"] == "cancel_order":
            # An authorised card is only charged on shipping, so cancelling releases the hold.
            before = {"status": order["status"], "eta": order["eta"], "refunded": order["refunded"]}
            self.orders.update(order, status="Cancelled", eta=None, refunded=order["paid"])
        elif action["kind"] == "change_address":
            before = {"address": order["address"], "address_changed_at": order["address_changed_at"]}
            self.orders.update(order, address=action["params"]["address"], address_changed_at=iso(utcnow()))
        else:
            self.orders.update(order, refunded=order["refunded"] + action["amount"])
        # Quotes are often confirmed in another order than they were made, and undo needs the real one.
        last = self.store.one("SELECT MAX(COALESCE(position, rowid)) AS n FROM actions")["n"]
        fields: dict[str, Any] = {"state": "executed", "executed_at": iso(utcnow()), "decided_by": by,
                                  "position": last + 1,
                                  "before": json.dumps(before) if before else None}
        if decision:
            fields["decision"] = json.dumps(decision.as_dict())
        self._save(action["id"], **fields)
        self.store.execute("INSERT INTO outbox (to_email, subject, created_at) VALUES (?, ?, ?)",
                           (order["email"], f"{describe(action)}: done", iso(utcnow())))
        self.store.add_message(action["conversation_id"], "system", f"{describe(action)} is done.",
                               meta={"action_id": action["id"]})
        self.store.log(by, "action.executed", order["id"], describe(action))
        return self._get(action["id"])


def describe(action: dict[str, Any]) -> str:
    if action["kind"] == "refund":
        return f"Refund of {money(action['amount'])} for {action['order_id']}"
    if action["kind"] == "cancel_order":
        return f"Cancellation of {action['order_id']}"
    return f"Address change for {action['order_id']}"
