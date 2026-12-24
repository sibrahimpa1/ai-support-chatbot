"""The order book: a local stand-in for the shop's order and payment systems.

Money is always whole cents. Every change bumps `version`, so an action decided on
an old copy of the order is refused instead of overwriting newer data.
"""

from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path
from typing import Any

from app.sla import ZONE
from app.store import Conflict, Store, iso, parse, utcnow

SCHEMA = """
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    customer TEXT NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL,       -- Processing | Shipped | Out for delivery | Delivered | Cancelled
    items TEXT NOT NULL,        -- [{name, price}]
    address TEXT NOT NULL,
    payments TEXT NOT NULL,     -- captured charges, in cents
    refunded INTEGER NOT NULL DEFAULT 0,
    rewards INTEGER NOT NULL DEFAULT 0,
    carrier TEXT, tracking TEXT, eta TEXT,
    placed_at TEXT NOT NULL,
    delivered_at TEXT,
    address_changed_at TEXT,
    version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email);
"""
JSON_COLUMNS = ("items", "address", "payments")


class OrderBook:
    def __init__(self, store: Store, file: Path):
        self.store = store
        store.add_schema(SCHEMA)
        if file.exists() and not store.one("SELECT 1 FROM orders LIMIT 1"):
            self._load(json.loads(file.read_text()))

    def _load(self, rows: list[dict[str, Any]]) -> None:
        now = utcnow()

        def ago(minutes: int | None) -> str | None:
            return None if minutes is None else iso(now - timedelta(minutes=minutes))

        with self.store.tx():
            for r in rows:
                self.store.execute(
                    "INSERT INTO orders (id, customer, email, status, items, address, payments,"
                    " rewards, carrier, tracking, eta, placed_at, delivered_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (r["id"], r["customer"], r["email"], r["status"], json.dumps(r["items"]),
                     json.dumps(r["address"]), json.dumps(r["payments"]), int(r.get("rewards", False)),
                     r.get("carrier"), r.get("tracking"), r.get("eta"),
                     ago(r["placed_minutes_ago"]), ago(r.get("delivered_minutes_ago"))),
                )

    @staticmethod
    def _row(row: dict[str, Any]) -> dict[str, Any]:
        for col in JSON_COLUMNS:
            row[col] = json.loads(row[col])
        row["paid"] = sum(row["payments"])
        row["total"] = sum(i["price"] for i in row["items"])
        return row

    def get(self, order_id: str) -> dict[str, Any] | None:
        row = self.store.one("SELECT * FROM orders WHERE id = ?", (order_id,))
        return self._row(row) if row else None

    def for_email(self, email: str) -> list[dict[str, Any]]:
        return [self._row(r) for r in self.store.query(
            "SELECT * FROM orders WHERE email = ? ORDER BY placed_at DESC", (email.lower(),))]

    def update(self, order: dict[str, Any], **fields: Any) -> None:
        cols = "".join(f"{k} = ?, " for k in fields)
        values = tuple(json.dumps(v) if k in JSON_COLUMNS else v for k, v in fields.items())
        if not self.store.changed(
            f"UPDATE orders SET {cols}version = version + 1 WHERE id = ? AND version = ?",
            (*values, order["id"], order["version"]),
        ):
            raise Conflict("The order changed in the meantime")


def for_chat(order: dict[str, Any], verified: bool) -> dict[str, Any]:
    """What the assistant may see. Order numbers are easy to guess, so without a verified
    customer it gets the status and nothing else."""
    basics = {"status": order["status"], "eta": order["eta"]}
    if order["delivered_at"]:
        basics |= {"eta": None, "delivered_on": f"{parse(order['delivered_at']).astimezone(ZONE):%A, %B %-d}"}
    if not verified:
        return basics
    return basics | {
        "carrier": order["carrier"],
        "tracking": order["tracking"], "items": [i["name"] for i in order["items"]],
        "total": f"${order['total'] / 100:.2f}",
    }
