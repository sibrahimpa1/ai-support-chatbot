"""FastAPI application: chat API for the widget and REST API for the support team."""

import json
import logging
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from app import sla
from app.actions import ActionError, describe
from app.auth import COOKIE, SESSION_HOURS, Accounts
from app.config import BASE_DIR, Settings, get_settings
from app.engine import INTENT_SOURCES, SupportEngine
from app.intents import INTENTS, extract_order_ids
from app.knowledge import Change, PublishBlocked
from app.policy import KINDS, REFUND_REASONS, Limits
from app.providers import build_provider
from app.reports import report
from app.security import BodyLimit, RateLimiter, SecurityHeaders
from app.seed import seed_demo_data, seed_staff
from app.store import Conflict, Store, iso, parse, utcnow

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("app")
FRONTEND_DIST = BASE_DIR.parent / "frontend" / "dist"

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
ClientId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9-]{8,64}$")]


class ChatRequest(BaseModel):
    message: Question
    conversation_id: str | None = Field(default=None, max_length=64)
    customer_name: str = Field(default="Guest", max_length=80)
    customer_email: str | None = Field(default=None, max_length=120)
    client_id: ClientId | None = None


class FeedbackRequest(BaseModel):
    helpful: bool


class TicketUpdate(BaseModel):
    status: Literal["open", "in_progress", "resolved"] | None = None
    priority: Literal["low", "normal", "high", "urgent"] | None = None
    version: int | None = None


class AgentReply(BaseModel):
    content: Text
    # The newest message the agent had on screen. Newer ones turn the reply into a conflict.
    last_message_id: int | None = None
    client_id: ClientId | None = None
    track: bool = True  # follow up on a promise in the text
    keeps: bool | None = None  # whether it keeps the open promise; by default yes, unless it was just made


class PromiseText(BaseModel):
    content: str = Field(max_length=4000)


class Note(BaseModel):
    content: Text


class Assignment(BaseModel):
    staff_id: int | None
    version: int | None = None


class Bulk(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=100)
    status: Literal["resolved"] | None = None
    priority: Literal["low", "normal", "high", "urgent"] | None = None
    staff_id: int | None = None


class Heartbeat(BaseModel):
    typing: bool = False


class Availability(BaseModel):
    status: Literal["available", "away"]


class StaffUpdate(BaseModel):
    skills: list[str] | None = Field(default=None, max_length=20)
    capacity: int | None = Field(default=None, ge=1, le=30)


class VerifyStart(BaseModel):
    order_id: str = Field(pattern=r"^\s*[Ff][Ww]-?\s?\d{5}\s*$")
    email: str = Field(min_length=3, max_length=120, pattern=r"^\s*[^@\s]+@[^@\s]+\s*$")


class VerifyConfirm(BaseModel):
    verification_id: str = Field(max_length=64)
    code: str = Field(pattern=r"^\d{6}$")


Line = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Address(BaseModel):
    line1: Line
    city: Line
    region: Line
    postcode: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[A-Za-z0-9 -]{3,10}$")]


class ActionRequest(BaseModel):
    order_id: str = Field(max_length=20)
    kind: Literal[KINDS]
    reason: Literal[REFUND_REASONS] | None = None
    items: list[int] = Field(default=[], max_length=50)
    address: Address | None = None
    amount: int | None = Field(default=None, ge=1, le=1_000_000)  # cents, staff goodwill only
    client_id: ClientId | None = None  # sent again with a retry, so a credit is never given twice

    def params(self) -> dict[str, Any]:
        if self.kind == "refund":
            if self.reason is None:
                raise HTTPException(422, "Choose a reason")
            extra = {"amount": self.amount} if self.reason == "goodwill" else {}
            return {"reason": self.reason, "items": self.items} | extra
        if self.kind == "change_address":
            if self.address is None:
                raise HTTPException(422, "Enter the new address")
            return {"address": self.address.model_dump()}
        return {}


class DecisionRequest(BaseModel):
    approve: bool
    note: str = Field(default="", max_length=500)


class LimitsUpdate(BaseModel):
    auto_refund: int = Field(ge=0, le=100_000)
    auto_refund_30d: int = Field(ge=0, le=500_000)
    agent_refund: int = Field(ge=0, le=500_000)
    change_window_minutes: int = Field(ge=0, le=1_440)
    claim_days: int = Field(ge=0, le=365)
    claim_days_rewards: int = Field(ge=0, le=365)


class ArticleDraft(BaseModel):
    id: str | None = Field(default=None, max_length=80)
    source: Line
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=120)]
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=20, max_length=3000)]
    questions: list[Annotated[str, StringConstraints(max_length=500)]] = Field(default=[], max_length=10)
    version: int | None = None
    reason: str = Field(default="", max_length=300)

    def change(self) -> Change:
        return Change(self.id, self.source, self.title, self.text)


class Restore(BaseModel):
    version: int
    reason: str = Field(default="", max_length=300)


class Reason(BaseModel):
    reason: str = Field(default="", max_length=300)


class GapDismissal(BaseModel):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    dismissed: bool = True


class IncidentText(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=80)]
    reply: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]


class IncidentReply(BaseModel):
    reply: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]


class IncidentEnd(BaseModel):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=1000)]
    close_tickets: bool = False


class SignIn(BaseModel):
    email: str = Field(max_length=120)
    password: str = Field(max_length=200)


class DemoSignIn(BaseModel):
    staff_id: int


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    limiter = RateLimiter()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store = Store(settings.database_path)
        engine = SupportEngine(settings, store, build_provider(settings))
        accounts = engine.accounts
        if settings.demo_mode:
            seed_staff(accounts)
            if settings.seed_demo_data:
                seed_demo_data(engine)
        elif settings.admin_email and settings.admin_password and not accounts.all():
            accounts.create("Admin", settings.admin_email, "lead", settings.admin_password)
        if not accounts.all():
            log.warning("No staff accounts. Set ADMIN_EMAIL and ADMIN_PASSWORD, or DEMO_MODE=true.")
        app.state.store, app.state.accounts, app.state.engine = store, accounts, engine
        log.info("LLM provider: %s", app.state.engine.provider.name)
        yield
        store.close()

    docs = {} if settings.demo_mode else {"docs_url": None, "redoc_url": None, "openapi_url": None}
    app = FastAPI(title="Fernway Support API", version="1.0.0", lifespan=lifespan, **docs)
    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    app.add_middleware(BodyLimit, max_bytes=settings.max_body_bytes)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                       allow_headers=["Content-Type", "X-Conversation-Token"])
    app.add_middleware(SecurityHeaders, widget_ancestors=settings.widget_origins)

    @app.exception_handler(Conflict)
    async def conflict(_: Request, exc: Conflict):
        return JSONResponse({"detail": str(exc)}, 409)

    @app.exception_handler(ActionError)
    async def refused(_: Request, exc: ActionError):
        return JSONResponse({"detail": str(exc)}, 422)

    @app.exception_handler(PublishBlocked)
    async def blocked(_: Request, exc: PublishBlocked):
        return JSONResponse({"detail": str(exc)}, 409)

    @app.exception_handler(LookupError)
    async def missing(_: Request, exc: LookupError):
        if type(exc) is not LookupError:  # a KeyError or IndexError is a bug, not a 404
            raise exc
        return JSONResponse({"detail": str(exc)}, 404)

    @app.exception_handler(RequestValidationError)
    async def invalid(_: Request, exc: RequestValidationError):
        # Without the input: broken text in it cannot be sent back.
        return JSONResponse({"detail": [{k: e[k] for k in ("type", "loc", "msg")} for e in exc.errors()]}, 422)

    @app.exception_handler(OverflowError)
    async def too_large(_: Request, exc: OverflowError):
        return JSONResponse({"detail": "Number is too large"}, 422)

    # Dependencies -----------------------------------------------------------

    def store() -> Store:
        return app.state.store

    def engine() -> SupportEngine:
        return app.state.engine

    def accounts() -> Accounts:
        return app.state.accounts

    def client_ip(request: Request) -> str:
        return request.client.host if request.client else "unknown"

    def limit(key: str, calls: int, window: float) -> None:
        wait = limiter.retry_after(key, calls, window)
        if wait:
            raise HTTPException(429, "Too many requests. Try again shortly.",
                                {"Retry-After": str(wait)})

    def staff(request: Request) -> dict[str, Any]:
        member = accounts().by_session(request.cookies.get(COOKIE))
        if member is None:
            raise HTTPException(401, "Sign in to continue")
        if request.method not in ("GET", "HEAD"):
            # The session cookie is SameSite=Strict; checking Origin covers older browsers.
            origin = request.headers.get("origin")
            if origin and origin not in origins and urlsplit(origin).netloc != request.headers.get("host"):
                raise HTTPException(403, "Request came from another site")
        return member

    Staff = Annotated[dict, Depends(staff)]

    def lead(member: Staff) -> dict[str, Any]:
        if member["role"] != "lead":
            raise HTTPException(403, "Only a team lead can do this")
        return member

    Lead = Annotated[dict, Depends(lead)]

    def customer(conv_id: str,
                 x_conversation_token: Annotated[str | None, Header()] = None) -> dict[str, Any]:
        """The customer's own conversation. A wrong id and a wrong token look the same."""
        conv = store().customer_conversation(conv_id, x_conversation_token)
        if conv is None:
            raise HTTPException(404, "Conversation not found")
        return conv

    Customer = Annotated[dict, Depends(customer)]

    def conversation_or_404(conv_id: str) -> dict:
        conv = store().get_conversation(conv_id)
        if conv is None:
            raise HTTPException(404, "Conversation not found")
        return conv

    def ticket_or_404(ticket_id: int) -> dict:
        ticket = store().get_ticket(ticket_id)
        if ticket is None:
            raise HTTPException(404, "Ticket not found")
        return ticket

    def promise_view(ticket: dict[str, Any] | None) -> dict[str, Any] | None:
        row = engine().promises.open_for(ticket["id"]) if ticket and ticket["promise_due"] else None
        return engine().promises.view(row, utcnow()) if row else None

    def for_customer(message: dict[str, Any] | None) -> dict[str, Any] | None:
        """Customers see the words, not the confidence, intent or staff surnames."""
        if message is None:
            return None
        titles = {c.id: c.title for c in engine().retriever.chunks}
        return {k: message[k] for k in ("id", "role", "content", "created_at", "meta")} | {
            "author": (message["author"] or "").split(" ")[0] or None,
            "sources": [titles[s] for s in message["sources"] if s in titles]}

    # Health -----------------------------------------------------------------

    @app.get("/api/health")
    def health():
        return {"status": "ok"} | engine().describe()

    @app.get("/api/ready")
    def ready():
        """Fails while the database cannot be read."""
        try:
            store().count_conversations()
        except Exception:
            log.exception("Readiness check failed")
            raise HTTPException(503, "Database unavailable") from None
        return {"status": "ready"}

    # Sessions ---------------------------------------------------------------

    def start_session(response: Response, member: dict[str, Any]) -> dict[str, Any]:
        response.set_cookie(COOKIE, accounts().open_session(member["id"]), httponly=True,
                            samesite="strict", secure=settings.secure_cookies,
                            max_age=SESSION_HOURS * 3600, path="/api")
        return member

    @app.post("/api/auth/sign-in")
    def sign_in(body: SignIn, request: Request, response: Response):
        limit(f"signin:{client_ip(request)}", 20, 900)
        limit(f"signin:{body.email.strip().lower()}", 8, 900)
        member = accounts().by_password(body.email, body.password)
        if member is None:
            raise HTTPException(401, "Email or password is wrong")
        return start_session(response, member)

    @app.post("/api/auth/demo")
    def demo_sign_in(body: DemoSignIn, response: Response):
        member = accounts().get(body.staff_id) if settings.demo_mode else None
        if member is None:
            raise HTTPException(404, "Not found")
        return start_session(response, member)

    @app.post("/api/auth/sign-out")
    def sign_out(request: Request, response: Response):
        accounts().close_session(request.cookies.get(COOKIE))
        response.delete_cookie(COOKIE, path="/api")
        return {"ok": True}

    @app.get("/api/auth/me")
    def me(request: Request):
        """Who is signed in, and in demo mode whom you can sign in as."""
        member = accounts().by_session(request.cookies.get(COOKIE))
        people = accounts().all() if settings.demo_mode else []
        return {"staff": member, "demo": settings.demo_mode,
                "demo_staff": [{k: p[k] for k in ("id", "name", "role")} for p in people]}

    # Widget -----------------------------------------------------------------

    @app.post("/api/chat")
    def chat(body: ChatRequest, request: Request,
             x_conversation_token: Annotated[str | None, Header()] = None):
        limit(f"chat:{client_ip(request)}", 60, 60)
        if body.conversation_id:
            customer(body.conversation_id, x_conversation_token)
            limit(f"chat:{body.conversation_id}", 20, 60)
        else:
            limit(f"new-chat:{client_ip(request)}", 20, 600)
        res = engine().handle_message(body.message, body.conversation_id, body.customer_name,
                                      body.customer_email, body.client_id)
        return {
            "conversation_id": res["conversation_id"], "token": res["token"],
            "escalated": res["escalated"], "ticket_id": res["ticket"]["id"] if res["ticket"] else None,
            "user_message": for_customer(res["user_message"]), "reply": for_customer(res["reply"]),
        }

    @app.get("/api/conversations/{conv_id}/messages")
    def conversation_messages(conv: Customer, after: int = 0):
        ticket = store().open_ticket_for(conv["id"])
        email = engine().actions.verified_email(conv)
        promise = promise_view(ticket)
        return {"status": conv["status"], "ticket_id": ticket["id"] if ticket else None,
                "agent": (ticket["assignee"] or "").split(" ")[0] or None if ticket else None,
                "verified": email is not None, "promise": promise["label"] if promise and not promise["late"] else None,
                "messages": [for_customer(m) for m in store().get_messages(conv["id"], after)]}

    @app.post("/api/conversations/{conv_id}/escalate")
    def escalate(conv: Customer):
        return {"ticket_id": engine().escalate_manually(conv["id"])["id"]}

    @app.post("/api/conversations/{conv_id}/feedback")
    def feedback(conv: Customer, body: FeedbackRequest):
        fields: dict = {"csat": 5 if body.helpful else 1}
        if body.helpful and conv["status"] == "bot_active":
            fields["status"] = "resolved"
        store().update_conversation(conv["id"], **fields)
        return {"ok": True}

    # Identity and order actions, for the customer ------------------------------

    def address_line(a: dict[str, str]) -> str:
        return f"{a['line1']}, {a['city']}, {a['region']} {a['postcode']}"

    def order_view(conv: dict[str, Any], order: dict[str, Any], actor: str) -> dict[str, Any]:
        keep = ("id", "customer", "status", "eta", "carrier", "tracking", "items", "address", "total",
                "paid", "payments", "refunded", "placed_at", "delivered_at", "rewards")
        return {k: order[k] for k in keep} | {"address_line": address_line(order["address"]),
                                              "options": engine().actions.options(conv, order, actor)}

    def action_view(action: dict[str, Any], internal: bool = False) -> dict[str, Any]:
        keep = ["id", "order_id", "kind", "title", "amount", "state", "params", "created_at", "note"]
        if internal:
            keep += ["decision", "requested_by", "requested_by_id", "decided_by", "executed_at"]
        view = {k: action[k] for k in keep}
        view["needs_approval"] = action["decision"]["outcome"] == "approval"
        if action["kind"] == "change_address":
            view["address_line"] = address_line(action["params"]["address"])
        if internal:
            view["reversible"] = action["state"] == "executed" and action["before"] is not None
        return view

    @app.post("/api/conversations/{conv_id}/verify")
    def verify(conv: Customer, body: VerifyStart, request: Request):
        limit(f"verify:{conv['id']}", 5, 900)
        limit(f"verify:{client_ip(request)}", 20, 3600)
        order_id = "FW-" + body.order_id.strip()[-5:]
        return engine().actions.start_verification(conv["id"], order_id, body.email)

    @app.post("/api/conversations/{conv_id}/verify/confirm")
    def verify_confirm(conv: Customer, body: VerifyConfirm, request: Request):
        limit(f"code:{client_ip(request)}", 30, 900)
        engine().actions.confirm_verification(conv["id"], body.verification_id, body.code)
        return {"verified": True}

    @app.get("/api/conversations/{conv_id}/orders")
    def my_orders(conv: Customer):
        email = engine().actions.verified_email(conv)
        if email is None:
            raise HTTPException(403, "Verify an order first")
        return [order_view(conv, o, "customer") for o in engine().orders.for_email(email)]

    @app.post("/api/conversations/{conv_id}/actions")
    def request_action(conv: Customer, body: ActionRequest):
        limit(f"action:{conv['id']}", 20, 600)
        return action_view(engine().actions.quote(conv, body.order_id, body.kind, body.params()))

    @app.post("/api/conversations/{conv_id}/actions/{action_id}/confirm")
    def confirm_action(conv: Customer, action_id: str):
        return action_view(engine().confirm_action(conv, action_id))

    # Support team -----------------------------------------------------------

    def ticket_view(ticket: dict[str, Any], viewers: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        if viewers is None:
            viewers = engine().router.present()
        return ticket | {"approvals": engine().actions.waiting_by_chat().get(ticket["conversation_id"], 0),
                         "promise": promise_view(ticket), "sla": sla.state(ticket, utcnow()),
                         "viewers": [v for v in viewers if v["ticket_id"] == ticket["id"]]}

    @app.get("/api/conversations")
    def conversations(_: Staff, status: str | None = None, q: str | None = Query(None, max_length=100),
                      limit: int = Query(50, ge=1, le=200)):
        return store().list_conversations(status, limit, q)

    @app.get("/api/conversations/{conv_id}")
    def conversation(conv_id: str, _: Staff):
        conv = conversation_or_404(conv_id)
        conv.pop("token_hash")
        return conv | {"messages": store().get_messages(conv_id, internal=True),
                       "tickets": [ticket_view(t) for t in store().list_tickets(conversation_id=conv_id)]}

    @app.post("/api/conversations/{conv_id}/take-over")
    def take_over(conv_id: str, member: Staff):
        """Step into a chat the bot is handling."""
        conversation_or_404(conv_id)
        with store().tx():
            ticket = engine().escalate_manually(conv_id, "Taken over by the team")
            if ticket["assignee_id"] != member["id"]:
                engine().router.give(ticket["id"], member, member["name"])
            store().log(member["name"], "ticket.taken", f"#{ticket['id']}")
            return ticket_view(ticket_or_404(ticket["id"]))

    @app.get("/api/tickets")
    def tickets(_: Staff, status: str | None = None):
        """Open work first, the reply due soonest at the top."""
        viewers = engine().router.present()
        engine().incidents.scan()
        known = engine().incidents.by_chat()
        rows = [ticket_view(t, viewers) | {"incident": known.get(t["conversation_id"])}
                for t in store().list_tickets(status)]
        return sorted(rows, key=lambda t: (
            t["status"] == "resolved", t["sla"]["phase"] == "resolve",
            t["sla"]["due_at"] if t["status"] != "resolved" else "",
            -(parse(t["resolved_at"]).timestamp() if t["resolved_at"] else 0)))

    def set_ticket(ticket_id: int, fields: dict[str, Any], member: dict[str, Any],
                   version: int | None = None) -> None:
        """Change status or priority. Call inside a transaction."""
        ticket = ticket_or_404(ticket_id)
        fields = {k: v for k, v in fields.items() if ticket[k] != v}
        if not fields:
            return
        conv_id = ticket["conversation_id"]
        log_detail = ", ".join(f"{k}: {v}" for k, v in fields.items())
        if fields.get("status") == "resolved":
            if waiting := engine().actions.waiting(conv_id):
                raise Conflict(f"{describe(waiting[0])} is still waiting for a decision")
            fields["resolved_at"] = iso(utcnow())
            engine().promises.resolved(ticket_id, fields["resolved_at"])
            store().update_conversation(conv_id, status="closed")
            store().add_message(conv_id, "system", "The support team marked this conversation as resolved.")
        elif "status" in fields and ticket["status"] == "resolved":
            other = store().open_ticket_for(conv_id)
            if other:
                raise Conflict(f"This customer already has open ticket #{other['id']}")
            fields["resolved_at"] = None
            engine().promises.reopened(ticket_id)
            store().update_conversation(conv_id, status="escalated")
            store().add_message(conv_id, "system", "The support team reopened this conversation.")
        store().update_ticket(ticket_id, version, **fields)
        store().log(member["name"], "ticket.updated", f"#{ticket_id}", log_detail)

    @app.patch("/api/tickets/{ticket_id}")
    def update_ticket(ticket_id: int, body: TicketUpdate, member: Staff):
        with store().tx():
            set_ticket(ticket_id, body.model_dump(exclude_none=True, exclude={"version"}), member, body.version)
            engine().router.drain()
            return ticket_view(ticket_or_404(ticket_id))

    @app.post("/api/tickets/bulk")
    def bulk(body: Bulk, member: Staff):
        """All of the selected tickets change, or none of them."""
        fields = {k: v for k, v in (("status", body.status), ("priority", body.priority)) if v}
        with store().tx():
            for ticket_id in dict.fromkeys(body.ids):
                if body.staff_id is not None:
                    give(ticket_id, body.staff_id, member)
                set_ticket(ticket_id, fields, member)
            engine().router.drain()
        return {"changed": len(set(body.ids))}

    def give(ticket_id: int, staff_id: int | None, member: dict[str, Any], version: int | None = None) -> None:
        ticket_or_404(ticket_id)
        person = accounts().get(staff_id) if staff_id is not None else None
        if staff_id is not None and person is None:
            raise HTTPException(404, "No such person")
        engine().router.give(ticket_id, person, member["name"], version)
        store().log(member["name"], "ticket.assigned", f"#{ticket_id}", person["name"] if person else "queue")

    @app.post("/api/tickets/{ticket_id}/assign")
    def assign(ticket_id: int, body: Assignment, member: Staff):
        with store().tx():
            give(ticket_id, body.staff_id, member, body.version)
            return ticket_view(ticket_or_404(ticket_id))

    @app.post("/api/tickets/{ticket_id}/reply")
    def reply(ticket_id: int, body: AgentReply, member: Staff):
        with store().tx():
            ticket = ticket_or_404(ticket_id)
            conv_id = ticket["conversation_id"]
            if body.client_id and (sent := store().message_by_client_id(conv_id, body.client_id)):
                return sent
            if ticket["status"] == "resolved":
                raise Conflict("This ticket is resolved. Reopen it to reply.")
            if body.last_message_id is not None:
                newer = [m for m in store().get_messages(conv_id, body.last_message_id)
                         if m["role"] in ("agent", "user")]
                if newer:
                    who = newer[-1]["author"] or "The customer"
                    raise Conflict(f"{who} wrote while you were typing. Check the new message first.")
            message = store().add_message(conv_id, "agent", body.content, author=member["name"],
                                          client_id=body.client_id)
            fields: dict = {}
            if not ticket["first_agent_reply_at"]:
                fields["first_agent_reply_at"] = message["created_at"]
            if ticket["status"] == "open":
                fields["status"] = "in_progress"
            if not ticket["assignee_id"]:
                fields |= {"assignee": member["name"], "assignee_id": member["id"]}
            store().update_ticket(ticket_id, **fields)
            engine().promises.replied(ticket_id, message, body.keeps, body.track)
            return message

    @app.post("/api/tickets/{ticket_id}/promise")
    def read_promise(ticket_id: int, body: PromiseText, _: Staff):
        """What a reply would promise, while it is being written."""
        ticket_or_404(ticket_id)
        return engine().promises.preview(ticket_id, body.content)

    @app.post("/api/promises/{promise_id}/done")
    def promise_done(promise_id: int, member: Staff):
        engine().promises.done(promise_id, member["name"])
        return {"ok": True}

    @app.post("/api/promises/{promise_id}/reopen")
    def promise_reopen(promise_id: int, member: Staff):
        engine().promises.reopen(promise_id, member["name"])
        return {"ok": True}

    @app.post("/api/tickets/{ticket_id}/notes")
    def note(ticket_id: int, body: Note, member: Staff):
        ticket = ticket_or_404(ticket_id)
        return store().add_message(ticket["conversation_id"], "note", body.content, author=member["name"])

    @app.post("/api/tickets/{ticket_id}/draft")
    def draft(ticket_id: int, member: Staff):
        limit(f"draft:{member['id']}", 30, 300)
        suggestion = engine().draft_reply(ticket_or_404(ticket_id)["conversation_id"])
        if suggestion is None:
            raise HTTPException(422, "The customer has not written anything yet")
        return suggestion

    @app.post("/api/tickets/{ticket_id}/presence")
    def presence(ticket_id: int, body: Heartbeat, member: Staff):
        ticket_or_404(ticket_id)
        return engine().router.seen(ticket_id, member["id"], body.typing)

    @app.delete("/api/tickets/{ticket_id}/presence")
    def leave(ticket_id: int, member: Staff):
        engine().router.left(ticket_id, member["id"])
        return {"ok": True}

    @app.get("/api/tickets/{ticket_id}/context")
    def context(ticket_id: int, member: Staff):
        """Everything about the customer that helps answer: orders, requests, earlier chats."""
        ticket = ticket_or_404(ticket_id)
        conv = conversation_or_404(ticket["conversation_id"])
        email = engine().actions.verified_email(conv)
        found = {o["id"]: o for o in engine().orders.for_email(email)} if email else {}
        for m in store().get_messages(conv["id"]):
            if m["role"] == "user":
                for oid in extract_order_ids(m["content"]):
                    if oid not in found and (o := engine().orders.get(oid)):
                        found[oid] = o
        earlier = store().query(
            "SELECT id, intent, status, created_at FROM conversations WHERE customer_email = ?"
            " AND id != ? ORDER BY created_at DESC LIMIT 5", (conv["verified_email"], conv["id"])
        ) if conv["verified_email"] else []
        return {
            "verified": email is not None,
            "orders": [order_view(conv, o, member["role"]) | {"mine": o["email"] == conv["verified_email"]}
                       for o in found.values()],
            "actions": [action_view(a, internal=True) for a in engine().actions.for_conversation(conv["id"])],
            "earlier": earlier,
        }

    @app.post("/api/tickets/{ticket_id}/request-verification")
    def request_verification(ticket_id: int, member: Staff):
        ticket = ticket_or_404(ticket_id)
        return store().add_message(ticket["conversation_id"], "system",
                                   f"{member['name'].split(' ')[0]} asked you to confirm it's you.",
                                   meta={"offer": {"kind": "verify", "reason": None}})

    @app.post("/api/tickets/{ticket_id}/actions")
    def staff_action(ticket_id: int, body: ActionRequest, member: Staff, dry_run: bool = False):
        """With dry_run, returns the decision and its rules without doing anything."""
        conv = conversation_or_404(ticket_or_404(ticket_id)["conversation_id"])
        if dry_run:
            order = engine().orders.get(body.order_id)
            if order is None:
                raise HTTPException(404, "Order not found")
            return engine().actions.evaluate(conv, order, body.kind, body.params(), member["role"]).as_dict()
        with store().tx():
            if body.client_id and (sent := engine().actions.sent(conv["id"], member["id"], body.client_id)):
                return action_view(sent, internal=True)
            quoted = engine().actions.quote(conv, body.order_id, body.kind, body.params(), member, body.client_id)
            return action_view(engine().confirm_action(conv, quoted["id"], member), internal=True)

    @app.post("/api/actions/{action_id}/decision")
    def decide(action_id: str, body: DecisionRequest, member: Staff):
        return action_view(engine().actions.decide(action_id, member, body.approve, body.note.strip()), internal=True)

    @app.post("/api/actions/{action_id}/reverse")
    def reverse(action_id: str, member: Staff):
        return action_view(engine().actions.reverse(action_id, member), internal=True)

    # Team and settings --------------------------------------------------------

    @app.get("/api/team")
    def team(_: Staff):
        load = engine().router.loads()
        return [p | {"load": load.get(p["id"], 0)} for p in accounts().all()]

    @app.post("/api/me/availability")
    def availability(body: Availability, member: Staff):
        moved = engine().router.set_status(member, body.status)
        store().log(member["name"], "staff.status", member["name"], body.status)
        return {"status": body.status, "returned": moved}

    @app.patch("/api/team/{staff_id}")
    def update_person(staff_id: int, body: StaffUpdate, member: Lead):
        if accounts().get(staff_id) is None:
            raise HTTPException(404, "No such person")
        if body.skills is not None and not set(body.skills) <= set(INTENTS):
            raise HTTPException(422, "Unknown skill")
        with store().tx():
            accounts().update(staff_id, body.skills, body.capacity)
            store().log(member["name"], "staff.updated", accounts().get(staff_id)["name"],
                        f"capacity {body.capacity}" if body.capacity else "skills")
            engine().router.drain()
        return accounts().get(staff_id)

    @app.get("/api/settings/limits")
    def limits(_: Staff):
        return engine().actions.limits().__dict__

    @app.put("/api/settings/limits")
    def set_limits(body: LimitsUpdate, member: Lead):
        with store().tx():
            before = engine().actions.limits().__dict__
            engine().actions.set_limits(Limits(**body.model_dump()))
            changes = [f"{k}: {before[k]} to {v}" for k, v in body.model_dump().items() if before[k] != v]
            if changes:
                store().log(member["name"], "limits.updated", "Refund limits", ", ".join(changes))
        return body

    @app.get("/api/audit")
    def audit(_: Lead, before: int | None = None):
        return store().query("SELECT * FROM audit WHERE id < ? ORDER BY id DESC LIMIT 50", (before or 2**62,))

    @app.get("/api/metrics")
    def metrics(_: Staff, days: int = Query(14, ge=1, le=90)):
        return store().metrics(days)

    @app.get("/api/report")
    def team_report(_: Staff, days: int = Query(14, ge=1, le=90)):
        return report(store(), days)

    @app.get("/api/model-quality")
    def model_quality(_: Staff):
        """Latest offline evaluation report (generated by `make eval`)."""
        path = BASE_DIR / "eval" / "results.json"
        if not path.exists():
            raise HTTPException(404, "No evaluation report yet. Run `make eval`.")
        return json.loads(path.read_text())

    @app.get("/api/knowledge-base")
    def knowledge_base(_: Staff, q: str | None = Query(None, max_length=500)):
        if q:
            articles = {a["id"]: a for a in engine().knowledge.articles()}
            return [articles[r.chunk.id] | {"score": round(r.score, 2)}
                    for r in engine().retriever.search(q, 8) if r.chunk.id in articles]
        return engine().knowledge.articles()

    # Knowledge loop -----------------------------------------------------------

    def valid(body: ArticleDraft) -> ArticleDraft:
        if body.source not in engine().knowledge.sections():
            raise HTTPException(422, "Unknown section")
        return body

    @app.get("/api/knowledge-base/sections")
    def sections(_: Staff):
        return list(engine().knowledge.sections())

    @app.post("/api/articles/check")
    def check_article(body: ArticleDraft, member: Staff):
        limit(f"check:{member['id']}", 60, 300)
        return engine().knowledge.check(valid(body).change(), body.questions)

    @app.post("/api/articles")
    def publish_article(body: ArticleDraft, member: Staff):
        return engine().knowledge.publish(valid(body).change(), member, body.questions, body.version, body.reason)

    @app.get("/api/articles/{article_id}/history")
    def article_history(article_id: str, _: Staff):
        return engine().knowledge.history(article_id)

    @app.post("/api/articles/{article_id}/restore")
    def restore_article(article_id: str, body: Restore, member: Staff):
        return engine().knowledge.restore(article_id, body.version, member, body.reason)

    @app.post("/api/articles/{article_id}/remove")
    def remove_article(article_id: str, body: Reason, member: Lead):
        return engine().knowledge.remove(article_id, member, body.reason)

    @app.get("/api/gaps")
    def gaps(_: Staff):
        return engine().knowledge.gaps()

    @app.get("/api/gaps/{key}")
    def gap(key: str, _: Staff):
        found = engine().knowledge.draft(key, {k: v[0] for k, v in INTENT_SOURCES.items()})
        if found is None:
            raise HTTPException(404, "This gap is closed")
        return found

    @app.post("/api/gaps/dismiss")
    def dismiss_gap(body: GapDismissal, member: Staff):
        if body.dismissed:
            engine().knowledge.dismiss(body.question, member["name"])
        else:
            engine().knowledge.undismiss(body.question)
        return {"ok": True}

    # Incidents ------------------------------------------------------------------

    @app.get("/api/incidents")
    def incidents(_: Staff):
        engine().incidents.scan()
        return engine().incidents.all()

    @app.post("/api/incidents")
    def report_incident(body: IncidentText, member: Lead):
        return engine().incidents.report(body.title, body.reply, member["name"])

    @app.post("/api/incidents/{incident_id}/open")
    def open_incident(incident_id: int, body: IncidentText, member: Lead):
        return engine().incidents.open(incident_id, body.title, body.reply, member["name"])

    @app.patch("/api/incidents/{incident_id}")
    def edit_incident(incident_id: int, body: IncidentReply, member: Lead):
        return engine().incidents.edit(incident_id, body.reply, member["name"])

    @app.post("/api/incidents/{incident_id}/dismiss")
    def dismiss_incident(incident_id: int, member: Lead):
        engine().incidents.dismiss(incident_id, member["name"])
        return {"ok": True}

    @app.post("/api/incidents/{incident_id}/resolve")
    def resolve_incident(incident_id: int, body: IncidentEnd, member: Lead):
        with store().tx():
            view, open_tickets = engine().incidents.resolve(incident_id, body.message, member["name"])
            for ticket_id in open_tickets if body.close_tickets else []:
                if engine().actions.waiting(ticket_or_404(ticket_id)["conversation_id"]):
                    continue  # a refund on it still needs a decision
                set_ticket(ticket_id, {"status": "resolved"}, member)
            engine().router.drain()
        return engine().incidents.view(engine().incidents.get(incident_id)) if body.close_tickets else view

    # Built frontend (docker / production): serve the SPA from the same origin.
    if FRONTEND_DIST.exists():
        root = FRONTEND_DIST.resolve()
        app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith("api/"):
                raise HTTPException(404, "Not found")
            if "\0" in path:
                raise HTTPException(404, "Not found")
            file = (root / path).resolve()
            if path and file.is_file() and root in file.parents:
                return FileResponse(file)
            return FileResponse(root / "index.html")

    return app


app = create_app()
