"""FastAPI application: chat API for the widget and REST API for the support team."""

import json
import logging
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from app.auth import COOKIE, SESSION_HOURS, Accounts
from app.config import BASE_DIR, Settings, get_settings
from app.engine import SupportEngine
from app.providers import build_provider
from app.security import BodyLimit, RateLimiter, SecurityHeaders
from app.seed import seed_demo_data, seed_staff
from app.store import Conflict, Store, iso, utcnow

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
        accounts = Accounts(store)
        if settings.demo_mode:
            seed_staff(accounts)
            if settings.seed_demo_data:
                seed_demo_data(store)
        elif settings.admin_email and settings.admin_password and not accounts.all():
            accounts.create("Admin", settings.admin_email, "lead", settings.admin_password)
        if not accounts.all():
            log.warning("No staff accounts. Set ADMIN_EMAIL and ADMIN_PASSWORD, or DEMO_MODE=true.")
        app.state.store, app.state.accounts = store, accounts
        app.state.engine = SupportEngine(settings, store, build_provider(settings))
        log.info("LLM provider: %s", app.state.engine.provider.name)
        yield
        store.close()

    docs = {} if settings.demo_mode else {"docs_url": None, "redoc_url": None, "openapi_url": None}
    app = FastAPI(title="Fernway Support API", version="1.0.0", lifespan=lifespan, **docs)
    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    app.add_middleware(BodyLimit, max_bytes=settings.max_body_bytes)
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True,
                       allow_methods=["GET", "POST", "PATCH", "DELETE"],
                       allow_headers=["Content-Type", "X-Conversation-Token"])
    app.add_middleware(SecurityHeaders, widget_ancestors=settings.widget_origins)

    @app.exception_handler(Conflict)
    async def conflict(_: Request, exc: Conflict):
        return JSONResponse({"detail": str(exc)}, 409)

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
        return engine().handle_message(body.message, body.conversation_id, body.customer_name,
                                       body.customer_email, body.client_id)

    @app.get("/api/conversations/{conv_id}/messages")
    def conversation_messages(conv: Customer, after: int = 0):
        return {"status": conv["status"], "messages": store().get_messages(conv["id"], after)}

    @app.post("/api/conversations/{conv_id}/escalate")
    def escalate(conv: Customer):
        return engine().escalate_manually(conv["id"])

    @app.post("/api/conversations/{conv_id}/feedback")
    def feedback(conv: Customer, body: FeedbackRequest):
        fields: dict = {"csat": 5 if body.helpful else 1}
        if body.helpful and conv["status"] == "bot_active":
            fields["status"] = "resolved"
        store().update_conversation(conv["id"], **fields)
        return {"ok": True}

    # Support team -----------------------------------------------------------

    @app.get("/api/conversations")
    def conversations(_: Staff, status: str | None = None, q: str | None = Query(None, max_length=100),
                      limit: int = Query(50, ge=1, le=200)):
        return store().list_conversations(status, limit, q)

    @app.get("/api/conversations/{conv_id}")
    def conversation(conv_id: str, _: Staff):
        conv = conversation_or_404(conv_id)
        conv.pop("token_hash")
        return conv | {"messages": store().get_messages(conv_id, internal=True),
                       "tickets": store().list_tickets(conversation_id=conv_id)}

    @app.get("/api/tickets")
    def tickets(_: Staff, status: str | None = None):
        return store().list_tickets(status)

    @app.patch("/api/tickets/{ticket_id}")
    def update_ticket(ticket_id: int, body: TicketUpdate, member: Staff):
        with store().tx():
            ticket = ticket_or_404(ticket_id)
            fields = body.model_dump(exclude_none=True, exclude={"version"})
            if fields.get("status") == "resolved" and ticket["status"] != "resolved":
                fields["resolved_at"] = iso(utcnow())
                store().update_conversation(ticket["conversation_id"], status="closed")
                store().add_message(ticket["conversation_id"], "system",
                                    "The support team marked this conversation as resolved.")
            if fields:
                store().update_ticket(ticket_id, body.version, **fields)
                store().log(member["name"], "ticket.update", f"#{ticket_id}",
                            ", ".join(f"{k}: {v}" for k, v in fields.items() if k != "resolved_at"))
            return store().get_ticket(ticket_id)

    @app.post("/api/tickets/{ticket_id}/reply")
    def reply(ticket_id: int, body: AgentReply, member: Staff):
        with store().tx():
            ticket = ticket_or_404(ticket_id)
            message = store().add_message(ticket["conversation_id"], "agent", body.content,
                                          author=member["name"])
            fields: dict = {}
            if not ticket["first_agent_reply_at"]:
                fields["first_agent_reply_at"] = message["created_at"]
            if ticket["status"] == "open":
                fields |= {"status": "in_progress", "assignee": ticket["assignee"] or member["name"],
                           "assignee_id": ticket["assignee_id"] or member["id"]}
            store().update_ticket(ticket_id, **fields)
            return message

    @app.get("/api/metrics")
    def metrics(_: Staff, days: int = Query(14, ge=1, le=90)):
        return store().metrics(days)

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
            return [
                {"id": r.chunk.id, "source": r.chunk.source, "title": r.chunk.title,
                 "text": r.chunk.text, "score": round(r.score, 2)}
                for r in engine().retriever.search(q, 8)
            ]
        return [c.__dict__ for c in engine().retriever.chunks]

    # Built frontend (docker / production): serve the SPA from the same origin.
    if FRONTEND_DIST.exists():
        root = FRONTEND_DIST.resolve()
        app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith("api/"):
                raise HTTPException(404, "Not found")
            file = (root / path).resolve()
            if path and file.is_file() and root in file.parents:
                return FileResponse(file)
            return FileResponse(root / "index.html")

    return app


app = create_app()
