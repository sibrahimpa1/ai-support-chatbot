"""Synthetic history and a live queue, so the workspace opens with real work in it.

Rows are written straight to the store with past timestamps. Chats from the widget go
through the real pipeline and show up next to them. Everything here is fictional.
"""

from __future__ import annotations

import json
import random
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from app import sla
from app.auth import Accounts
from app.promises import Promises
from app.store import Store, iso, utcnow

if TYPE_CHECKING:
    from app.engine import SupportEngine

NAMES = [
    "Taylor Brooks", "Jamie Park", "Quinn Murphy", "Drew Patel", "Rowan Silva", "Emerson Gray",
    "Harper Ito", "Skyler Moss", "Dakota Reyes", "Reese Okafor", "Parker Lund", "Noor Haddad",
    "Elliot Marsh", "Imani Cole", "Jonas Weber", "Lucia Ferri", "Mika Laine", "Theo Barros",
    "Wren Castillo", "Yuki Tanaka",
]

# (name, role, skills, capacity)
STAFF = [
    ("Maya Lindqvist", "lead", ("returns_refunds", "complaint", "human_handoff", "order_change"), 6),
    ("Luis Ortega", "agent", ("billing", "account", "returns_refunds"), 5),
    ("Priya Raman", "agent", ("product_info", "shipping", "order_status", "store_info"), 5),
    ("Tomas Hale", "agent", ("order_status", "order_change", "shipping", "human_handoff"), 4),
]


def seed_staff(accounts: Accounts) -> None:
    """Demo accounts have no password: they only open through the demo sign-in."""
    if not accounts.all():
        for name, role, skills, capacity in STAFF:
            accounts.create(name, f"{name.split()[0].lower()}@fernway.example", role,
                            skills=skills, capacity=capacity)


@dataclass
class Topic:
    intent: str
    weight: int
    questions: tuple[str, ...]
    reply: str
    reason: str | None = None  # set when the bot hands over
    priority: str = "normal"
    agent: tuple[str, ...] = ()  # what the team answered
    unhappy: float = 0.08  # share of thumbs down among the ratings
    promise: str | None = None  # what the team says before looking into it


HISTORY = [
    Topic("order_status", 30, ("Where is my order FW-10234?", "Can you check where my package is",
          "Has my order shipped yet?", "tracking says label created, what does that mean"),
          "I can check that for you. What's your order number?"),
    Topic("shipping", 24, ("How long does express shipping take?", "How much is standard shipping?",
          "Do you ship to Canada?", "what does shipping to the UK cost", "is delivery free over a certain amount"),
          "Standard shipping is free on orders over $75. Express takes 1-2 business days and costs $19.95."),
    Topic("returns_refunds", 26, ("How do I return a jacket that doesn't fit?", "When will I get my refund?",
          "How many days do I have to return something?", "can I swap these boots for another size"),
          "You can return any unused item within 60 days. Go to Account > Orders and click \"Start a return\"."),
    Topic("billing", 12, ("Can I use two promo codes on one order?", "Do you take Klarna?",
          "when is my card charged", "how do I check my gift card balance"),
          "Only one promo code can be used per order. We accept cards, PayPal, Apple Pay, Google Pay and Klarna."),
    Topic("account", 9, ("I forgot my password", "How do I change my email address?", "how do rewards points work"),
          "Click \"Sign in\" and then \"Forgot password\". The reset link is valid for 30 minutes."),
    Topic("product_info", 14, ("Do your hiking boots run small?", "Is the tent covered by warranty?",
          "how should I wash the down jacket", "when will the Cascade pack be back in stock"),
          "Hiking boots run half a size small. All Fernway-brand gear has a lifetime warranty against defects."),
    Topic("store_info", 6, ("What are your store hours in Denver?", "Can I pick up my order in the store?"),
          "Our store at 1450 Larimer Street is open daily from 10 AM to 7 PM."),
    Topic("order_change", 8, ("Can I cancel my order? I placed it 20 minutes ago", "I need to change the size on my order"),
          "Orders can be cancelled within 1 hour of being placed."),
    # Handed to people.
    Topic("billing", 6, ("I was charged twice for the same order", "there are two charges from you on my card"),
          "I've passed this to a billing specialist.", "Needs manual action (damage, billing error or claim)", "high",
          ("I can see the second charge and have refunded it. It shows up in 3-5 business days.",),
          promise="I'm checking this with our payment provider. I'll get back to you within the hour."),
    Topic("human_handoff", 7, ("Can I talk to a real person please?", "agent please"),
          "Of course. I've connected you with our support team.", "Customer requested a human agent", "normal",
          ("Hi, I'm here now. What can I do for you?",),
          promise="Let me look into that. I'll have an answer for you within the hour."),
    Topic("complaint", 4, ("This is the second time my package arrived damaged. Unacceptable!",
          "Three weeks and still no refund, this is ridiculous"),
          "I'm really sorry about this experience.", "Frustrated customer / complaint", "high",
          ("I'm sorry, that should not have happened. A replacement is on its way today, free of charge.",)),
    Topic("product_info", 5, ("My tent pole snapped on the first trip, is that covered?",
          "the zipper on my backpack broke after a month"),
          "Warranty claims are reviewed by our team.", "Needs manual action (damage, billing error or claim)", "normal",
          ("That is a warranty case. Send a photo of the damage and we'll ship the part.",)),
    # Questions the help center does not cover. The bot answers badly or gives up.
    Topic("billing", 13, ("Do you have a student discount?", "any discount for students?",
          "is there a student discount I can use", "I'm a student, do I get a discount"),
          "Enter promo codes in the cart before checkout. Only one promo code can be used per order.",
          "Low confidence (0.31)", "low",
          ("Yes, students get 15% off full-price gear. Verify your student email under Account > Settings > Discounts and the code arrives right away. It can't be combined with other promo codes.",
           "Students get 15% off. You verify a student email in your account settings."), 0.8),
    Topic("order_change", 10, ("Can you gift wrap my order?", "do you offer gift wrapping", "can I add a gift note to the order",
          "is gift wrapping available at checkout"),
          "To exchange for a different size or color, start a return and choose \"Exchange\".",
          "Low confidence (0.28)", "low",
          ("We offer gift wrapping for $5 per item. Tick \"This is a gift\" in the cart and add a note of up to 200 characters. Tents, packs and kayaks are too large to wrap.",
           "Gift wrapping is $5 per item, you select it in the cart."), 0.8),
    Topic("other", 7, ("Do you rent kayaks?", "can I rent a kayak for the weekend", "kayak rental prices"),
          "I don't want to give you a wrong answer, so I've passed your question to our support team.",
          "Low confidence (0.19)", "low",
          ("We rent kayaks at the Denver store from May to September, $45 a day or $110 for a weekend, paddle and vest included. Book by phone at least a day ahead.",), 0.6),
    Topic("shipping", 7, ("Can you ship stove fuel canisters?", "do you ship camping gas", "can fuel canisters be shipped to Alaska"),
          "Standard shipping takes 3-5 business days within the continental US.",
          "Low confidence (0.34)", "low",
          ("Fuel canisters only ship by ground within the continental US. We can't send them to Alaska, Hawaii or abroad, and they can't be returned.",), 0.8),
    Topic("billing", 1, ("my card was declined at checkout",),
          "If a payment fails, try another payment method.", "Low confidence (0.33)", "normal",
          ("Your bank blocked it. Please try again after confirming with them.",)),
]

PAYMENT_SPIKE = (
    "Checkout keeps saying payment failed", "I can't pay, the checkout gives an error", "payment failed at checkout three times",
    "I get an error when I try to pay", "the payment page crashes when I click place order", "why does checkout say payment failed",
    "payment error at checkout, my card is fine", "can't complete checkout, payment fails every time", "checkout payment error again",
)


@dataclass
class Live:
    name: str
    minutes_ago: int
    category: str
    priority: str
    reason: str
    turns: tuple[tuple[str, str], ...]  # (role, text)
    order: str | None = None


# The open queue. Tickets with an "agent" turn are already being worked on.
QUEUE = [
    Live("Jordan Lee", 26, "returns_refunds", "high", "Refund needs approval",
         (("user", "My Cascade backpack arrived with a torn shoulder strap. I'd like my money back"),
          ("assistant", "I'm sorry about that. Damage on arrival is always covered, and you don't need to send it back.")), "FW-10236"),
    Live("Morgan Diaz", 21, "billing", "high", "Needs manual action (damage, billing error or claim)",
         (("user", "You charged me twice for the headlamp, order FW-10239"),
          ("assistant", "If you were charged twice, the second charge is usually a temporary hold. I've also opened a ticket so a specialist can check."))),
    Live("Riley Chen", 34, "order_status", "normal", "Customer requested a human agent",
         (("user", "FW-10237 says out for delivery since yesterday"),
          ("assistant", "Order FW-10237 is currently **Out for delivery**, estimated delivery: today by 8 PM."),
          ("user", "It said that yesterday too. Can someone check with FedEx?"),
          ("assistant", "Of course. I've connected you with our support team."))),
    Live("Avery Shah", 95, "product_info", "normal", "Needs manual action (damage, billing error or claim)",
         (("user", "The zipper on my Alpine sleeping bag split open on the second night, FW-10240"),
          ("assistant", "All Fernway-brand gear has a lifetime warranty against defects. A specialist will take a look."),
          ("agent", "Hi Avery, sorry to hear that. Could you send a photo of the zipper and the label inside the bag?"),
          ("user", "Sure, photos are on their way to your support address. Do I have to send the bag in?"))),
    Live("Noor Haddad", 47, "complaint", "urgent", "Frustrated customer / complaint",
         (("user", "Third email about my missing rain jacket. This is ridiculous, I leave for Iceland on Monday!"),
          ("assistant", "I'm really sorry about this experience. I've flagged your conversation as a priority."))),
    Live("Elliot Marsh", 130, "account", "normal", "Customer requested a human agent",
         (("user", "My rewards points disappeared after I changed my email"),
          ("assistant", "You can update your email under Account > Settings."),
          ("user", "I did that, now the points are gone. I need a person"),
          ("assistant", "Of course. I've connected you with our support team."),
          ("agent", "Hi Elliot, I found the old account. I'm merging both now, your 640 points will be back within the hour."))),
    Live("Wren Castillo", 300, "shipping", "normal", "Customer requested a human agent",
         (("user", "My parcel to Boulder has not moved for four days. Can a person check?"),
          ("assistant", "Of course. I've connected you with our support team."),
          ("agent", "Hi Wren, that is too long. I'll ask the carrier and get back to you within the hour."))),
    Live("Lucia Ferri", 58, "shipping", "low", "Low confidence (0.33)",
         (("user", "Can you deliver to a hostel in Banff if I arrive before the parcel?"),
          ("assistant", "I'm not fully sure, so I've passed it to our support team."))),
    Live("Jonas Weber", 12, "returns_refunds", "normal", "Customer requested a human agent",
         (("user", "I returned two items but only one shows up in the refund"),
          ("assistant", "Refunds are issued within 3 business days after the warehouse receives your return."),
          ("user", "The other one arrived in the same box. Can a person look at it?"),
          ("assistant", "Of course. I've connected you with our support team."))),
]


def seed_demo_data(engine: "SupportEngine", conversations: int = 380, days: int = 30, seed: int = 7) -> int:
    if engine.store.count_conversations() > 0:
        return 0
    with engine.store.tx():
        created = _history(engine.store, engine.promises, random.Random(seed), conversations, days)
        created += _queue(engine)
        created += _spike(engine, random.Random(seed + 1))
    return created


def _email(name: str) -> str:
    return name.split()[0].lower() + "@example.com"


def _history(store: Store, promises: Promises, rng: random.Random, conversations: int, days: int) -> int:
    now = utcnow()
    staff = store.query("SELECT id, name, skills FROM staff")
    starts = []
    for _ in range(conversations):
        # Volume grows toward today, with quieter weekends.
        offset = min(int(rng.triangular(0, days, 0)), days - 1)
        if (now - timedelta(days=offset)).weekday() >= 5 and rng.random() < 0.4:
            offset = min(offset + 2, days - 1)
        starts.append(now - timedelta(days=offset, hours=rng.uniform(4, 20)))
    for start in sorted(starts):
        topic = rng.choices(HISTORY, weights=[t.weight for t in HISTORY])[0]
        name = rng.choice(NAMES)
        conv = store.create_conversation(name, _email(name), at=start)["id"]
        store.add_message(conv, "user", rng.choice(topic.questions), at=start)
        ms = max(int(rng.gauss(1400, 350)), 350)
        bot_at = start + timedelta(milliseconds=ms)
        gap = topic.unhappy > 0.5
        # A weak answer is sometimes accepted by the bot and only the rating shows it.
        handed_over = topic.reason is not None and not (gap and rng.random() < 0.35)
        confidence = rng.uniform(0.72, 0.97) if topic.reason is None else rng.uniform(0.18, 0.42)
        store.add_message(conv, "assistant", topic.reply, intent=topic.intent, confidence=round(confidence, 2),
                          response_ms=ms, at=bot_at)
        rated = rng.random() < 0.55
        csat = (1 if rng.random() < topic.unhappy else 5) if rated else None
        if not handed_over:
            store.update_conversation(conv, at=bot_at, intent=topic.intent, csat=csat,
                                      status="resolved" if rng.random() < 0.85 else "bot_active")
            continue
        ticket = store.create_ticket(conv, reason=topic.reason, priority=topic.priority, category=topic.intent,
                                     summary="", at=bot_at)
        skilled = [s for s in staff if topic.intent in json.loads(s["skills"])] or staff
        agent = rng.choice(skilled) if skilled else {"id": None, "name": "Support"}
        target = sla.REPLY[topic.priority]
        replied = sla.add_minutes(bot_at, target * rng.triangular(0.05, 1.25, 0.35))
        resolved = min(sla.add_minutes(replied, rng.uniform(5, 90)), now - timedelta(minutes=5))
        replied = min(replied, resolved)
        answer = rng.choice(topic.agent)
        if topic.promise and resolved - replied > timedelta(minutes=5):
            made = store.add_message(conv, "agent", topic.promise, author=agent["name"], at=replied)
            promises.replied(ticket["id"], made, None, True)
            made = store.add_message(conv, "agent", answer, author=agent["name"], at=resolved)
            promises.replied(ticket["id"], made, True, False)
        else:
            store.add_message(conv, "agent", answer, author=agent["name"], at=replied)
        store.update_ticket(ticket["id"], status="resolved", assignee=agent["name"], assignee_id=agent["id"],
                            first_agent_reply_at=iso(replied), resolved_at=iso(resolved))
        store.update_conversation(conv, at=resolved, intent=topic.intent, status="closed",
                                  csat=(5 if rng.random() < 0.85 else 1) if rated else None)
    return conversations


def _turns(store: Store, conv: str, turns: tuple[tuple[str, str], ...], start: datetime, end: datetime,
           intent: str, author: str = "") -> dict[str, Any]:
    """Spread the messages between start and end."""
    first_agent = last_agent = None
    for i, (role, text) in enumerate(turns):
        at = start + timedelta(seconds=2 * i) if i < 2 else start + (end - start) * (i / len(turns))
        message = store.add_message(conv, role, text, at=at, author=author if role == "agent" else None,
                                    intent=intent if role == "assistant" else None,
                                    confidence=round(0.34 + len(text) % 50 / 100, 2) if role == "assistant" else None,
                                    response_ms=900 if role == "assistant" else None)
        first_agent = first_agent or (at if role == "agent" else None)
        last_agent = message if role == "agent" else last_agent
    return {"first_agent": first_agent, "last_agent": last_agent}


def _queue(engine: "SupportEngine") -> int:
    store, now = engine.store, utcnow()
    for item in sorted(QUEUE, key=lambda q: -q.minutes_ago):
        start = now - timedelta(minutes=item.minutes_ago)
        conv = store.create_conversation(item.name, _email(item.name), at=start)["id"]
        ticket = store.create_ticket(conv, reason=item.reason, priority=item.priority, category=item.category,
                                     summary="", at=start + timedelta(seconds=3))
        if item.order:
            store.update_conversation(conv, verified_email=_email(item.name),
                                      verified_until=iso(now + timedelta(hours=8)))
        engine.router.assign(ticket["id"])
        owner = store.get_ticket(ticket["id"])["assignee"] or ""
        done = _turns(store, conv, item.turns, start, now, item.category, owner)
        if done["first_agent"]:
            store.update_ticket(ticket["id"], status="in_progress", first_agent_reply_at=iso(done["first_agent"]))
            engine.promises.replied(ticket["id"], done["last_agent"], None, True)
        if item.order:
            quote = engine.actions.quote(store.get_conversation(conv), item.order, "refund",
                                         {"reason": "damaged", "items": [0]})
            engine.actions.confirm(store.get_conversation(conv), quote["id"])
        store.update_conversation(conv, at=start, status="escalated", intent=item.category)
    return len(QUEUE)


def _spike(engine: "SupportEngine", rng: random.Random) -> int:
    """A checkout outage that began in the last hour and a half."""
    store, now = engine.store, utcnow()
    for i, text in enumerate(PAYMENT_SPIKE):
        start = now - timedelta(minutes=95 - i * 10)
        name = NAMES[(i * 3 + 1) % len(NAMES)]
        conv = store.create_conversation(name, _email(name), at=start)["id"]
        handed = i % 3 != 2
        answer = ("I've passed this to a billing specialist." if handed else
                  "If a payment fails, check the card details with your bank or try another payment method.")
        _turns(store, conv, (("user", text), ("assistant", answer)),
               start, now, "billing")
        store.update_conversation(conv, at=start, intent="billing", status="bot_active")
        if handed:
            ticket = store.create_ticket(conv, reason="Needs manual action (damage, billing error or claim)",
                                         priority="normal", category="billing", summary="",
                                         at=start + timedelta(seconds=3))
            engine.router.assign(ticket["id"])
            store.update_conversation(conv, at=start, status="escalated")
    return len(PAYMENT_SPIKE)
