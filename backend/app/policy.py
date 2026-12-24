"""What may be done to an order, by whom, and why.

`evaluate` is a pure function: the same order, limits and clock always give the same
decision, along with every rule that was checked. The model never takes part in it.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any

from app.store import parse

KINDS = ("cancel_order", "change_address", "refund")
REFUND_REASONS = ("damaged", "missing", "duplicate_charge", "goodwill")

AUTO, APPROVAL, DENIED = "auto", "approval", "denied"


@dataclass(frozen=True)
class Limits:
    """Editable in Settings by a team lead. Money in cents."""

    auto_refund: int = 7_500  # largest refund a customer gets without a person looking
    auto_refund_30d: int = 15_000  # the same customer's total over 30 days
    agent_refund: int = 20_000  # above this on one order only a lead can approve
    change_window_minutes: int = 60
    claim_days: int = 60
    claim_days_rewards: int = 90


@dataclass
class Rule:
    label: str
    ok: bool
    detail: str
    blocks: bool = True  # False: failing it needs a person, not a refusal


@dataclass
class Decision:
    outcome: str
    amount: int = 0
    approver: str | None = None  # "agent" or "lead" when a person has to decide
    rules: list[Rule] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)

    @property
    def refusal(self) -> str | None:
        return next((r.detail for r in self.rules if r.blocks and not r.ok), None)


def money(cents: int) -> str:
    return f"${cents / 100:,.2f}"


def evaluate(
    kind: str,
    order: dict[str, Any],
    params: dict[str, Any],
    *,
    limits: Limits,
    now: datetime,
    verified: bool,
    actor: str = "customer",  # customer | agent | lead
    refunded_30d: int = 0,
    pending: int = 0,
    claimed_items: frozenset[int] = frozenset(),
    duplicate_claimed: bool = False,
) -> Decision:
    rules: list[Rule] = []
    amount = 0
    total = 0  # refunds on this order, with this one
    status = order["status"]
    age = (now - parse(order["placed_at"])).total_seconds() / 60
    window = limits.change_window_minutes

    if kind in ("cancel_order", "change_address"):
        rules.append(Rule("Customer identity", verified,
                          "Verified with a one-time code" if verified else "Customer has not verified who they are"))
        rules.append(Rule("Not packed yet", status == "Processing",
                          "Order is still processing" if status == "Processing"
                          else f"Order is already {status.lower()}"))
        in_time = age <= window
        rules.append(Rule(f"Within {window} minutes", in_time,
                          f"Placed {int(age)} minutes ago" if in_time
                          else f"Changes are possible for {window} minutes after ordering",
                          # A person may still catch a late change before the parcel is packed.
                          blocks=actor == "customer"))
        if kind == "cancel_order":
            amount = order["paid"] - order["refunded"]
        else:
            same = params.get("address") == order["address"]
            rules.append(Rule("New address", not same,
                              "Differs from the current address" if not same else "This is already the address"))
            moved = order["address_changed_at"] is not None
            rules.append(Rule("First address change", not moved,
                              "Address was not changed before" if not moved
                              else "Address was already changed once", blocks=False))

    elif kind == "refund":
        reason = params["reason"]
        charged = order["paid"] - order["refunded"] - pending
        spent = order["refunded"] + pending
        if reason == "duplicate_charge":
            extra = order["paid"] - order["total"]
            twice = len(order["payments"]) > 1 and extra > 0
            amount = extra if twice else 0
            rules.append(Rule("Charged more than once", twice,
                              f"{len(order['payments'])} charges of {money(order['payments'][0])}" if twice
                              else "Only one charge was made for this order"))
            rules.append(Rule("First claim", not duplicate_claimed,
                              "The extra charge was already handled" if duplicate_claimed else "Not claimed before"))
        elif reason == "goodwill":
            amount = int(params.get("amount") or 0)
            rules.append(Rule("Staff only", actor != "customer", "Goodwill credits are given by the team"))
            rules.append(Rule("Amount", amount > 0, money(amount)))
        else:
            chosen = sorted(set(params.get("items") or []))
            valid = bool(chosen) and all(0 <= i < len(order["items"]) for i in chosen)
            amount = sum(order["items"][i]["price"] for i in chosen) if valid else 0
            rules.append(Rule("Items", valid, f"{len(chosen)} selected" if valid else "Choose at least one item"))
            again = claimed_items & set(chosen)
            rules.append(Rule("First claim", not again,
                              f"{order['items'][min(again)]['name']} was already refunded or is being reviewed"
                              if again else "Not claimed before"))
            delivered = status == "Delivered" and order["delivered_at"] is not None
            rules.append(Rule("Delivered", delivered,
                              "Order was delivered" if delivered else f"Order is {status.lower()}"))
            if delivered:
                days = (now - parse(order["delivered_at"])).days
                allowed = limits.claim_days_rewards if order["rewards"] else limits.claim_days
                rules.append(Rule(f"Within {allowed} days", days <= allowed,
                                  f"Delivered {days} days ago", blocks=actor == "customer"))
        rules.append(Rule("Not refunded already", 0 < amount <= charged,
                          f"{money(charged)} can still be refunded" if charged > 0
                          else "Nothing left to refund"))
        total = spent + amount
        if actor == "customer":
            rules.append(Rule("Customer identity", verified,
                              "Verified with a one-time code" if verified else "Customer has not verified who they are"))
            rules.append(Rule(f"Up to {money(limits.auto_refund)}", amount <= limits.auto_refund,
                              money(amount), blocks=False))
            month = refunded_30d + pending + amount
            rules.append(Rule(f"Up to {money(limits.auto_refund_30d)} in 30 days",
                              month <= limits.auto_refund_30d, f"{money(month)} with this one", blocks=False))
            moved = order["address_changed_at"] is not None
            rules.append(Rule("No recent address change", not moved,
                              "Address unchanged" if not moved else "Address was changed on this order",
                              blocks=False))
        elif actor == "agent":
            # Counted per order, so a large refund cannot be split into small ones.
            rules.append(Rule(f"Up to {money(limits.agent_refund)}", total <= limits.agent_refund,
                              f"{money(total)} with this one" if spent else money(amount), blocks=False))
    else:
        raise ValueError(f"Unknown action: {kind}")

    if any(r.blocks and not r.ok for r in rules):
        return Decision(DENIED, amount, None, rules)
    if all(r.ok for r in rules) or actor == "lead":
        return Decision(AUTO, amount, None, rules)
    if actor == "agent" and kind != "refund":
        return Decision(AUTO, amount, None, rules)
    return Decision(APPROVAL, amount, "lead" if max(amount, total) > limits.agent_refund else "agent", rules)
