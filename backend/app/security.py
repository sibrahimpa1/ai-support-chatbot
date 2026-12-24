"""Passwords, rate limits and the HTTP middleware every response passes through."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
from collections import OrderedDict, deque

SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}${hashlib.scrypt(password.encode(), salt=salt, **SCRYPT).hex()}"


_UNKNOWN = hash_password(secrets.token_hex(16))


def check_password(password: str, stored: str | None) -> bool:
    """Takes the same time whether or not the account exists."""
    salt, expected = (stored or _UNKNOWN).split("$")
    actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), **SCRYPT).hex()
    return hmac.compare_digest(actual, expected) and stored is not None


class RateLimiter:
    """Sliding window per key, held in memory. The number of keys is bounded."""

    def __init__(self, max_keys: int = 20_000):
        self._hits: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()
        self._max_keys = max_keys

    def retry_after(self, key: str, limit: int, window: float, now: float | None = None) -> int:
        """0 when the call is allowed, otherwise the seconds to wait."""
        now = time.monotonic() if now is None else now
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            self._hits.move_to_end(key)
            while hits and hits[0] <= now - window:
                hits.popleft()
            if len(hits) >= limit:
                return max(1, int(hits[0] + window - now) + 1)
            hits.append(now)
            while len(self._hits) > self._max_keys:
                self._hits.popitem(last=False)
            return 0


class BodyLimit:
    """Refuses oversized requests, including chunked ones that declare no length."""

    def __init__(self, app, max_bytes: int):
        self.app, self.max_bytes = app, max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        declared = dict(scope["headers"]).get(b"content-length", b"0")
        if not declared.isdigit() or int(declared) > self.max_bytes:
            return await self._refuse(send)
        chunks, size, more = [], 0, True
        while more:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunks.append(message.get("body", b""))
            size += len(chunks[-1])
            if size > self.max_bytes:
                return await self._refuse(send)
            more = message.get("more_body", False)
        body, sent = b"".join(chunks), False

        async def replay():
            nonlocal sent
            if sent:
                return await receive()
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}

        await self.app(scope, replay, send)

    @staticmethod
    async def _refuse(send):
        body = json.dumps({"detail": "Request is too large"}).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"),
                                (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


class SecurityHeaders:
    """CSP and friends. Only the widget may be framed, and only by the listed sites."""

    def __init__(self, app, widget_ancestors: str):
        self.app, self.widget_ancestors = app, widget_ancestors

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        widget = path == "/widget"
        ancestors = self.widget_ancestors if widget else "'none'"
        csp = ("default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; "
               f"form-action 'self'; frame-ancestors {ancestors}")

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                extra = {b"x-content-type-options": b"nosniff",
                         b"referrer-policy": b"strict-origin-when-cross-origin",
                         b"permissions-policy": b"camera=(), microphone=(), geolocation=()"}
                # The API docs (demo mode only) load Swagger from a CDN.
                if path != "/docs":
                    extra[b"content-security-policy"] = csp.encode()
                if not widget:
                    extra[b"x-frame-options"] = b"DENY"
                if path.startswith("/api/"):
                    extra[b"cache-control"] = b"no-store"
                message = {**message, "headers": [*message["headers"], *extra.items()]}
            await send(message)

        await self.app(scope, receive, send_with_headers)
