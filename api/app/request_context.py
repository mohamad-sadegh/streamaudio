"""Per-request context so audit writes can pick up IP and User-Agent."""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any

from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from app.device_info import request_client_meta
from app.security import client_ip

current_request: ContextVar[Request | None] = ContextVar("current_request", default=None)
current_ws_meta: ContextVar[dict[str, Any] | None] = ContextVar(
    "current_ws_meta", default=None
)


class RequestContextMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive=receive)
        token = current_request.set(request)
        try:
            await self.app(scope, receive, send)
        finally:
            current_request.reset(token)


def meta_from_request(request: Request | None = None) -> dict[str, Any]:
    req = request or current_request.get()
    if req is None:
        ws_meta = current_ws_meta.get()
        if ws_meta:
            return ws_meta
        return request_client_meta()
    return request_client_meta(
        ip=client_ip(req),
        user_agent=req.headers.get("user-agent"),
    )


def meta_from_websocket(ws: Any) -> dict[str, Any]:
    headers = getattr(ws, "headers", {}) or {}
    xf = headers.get("x-forwarded-for") if hasattr(headers, "get") else None
    ip = ""
    if xf:
        ip = str(xf).split(",")[0].strip()
    elif getattr(ws, "client", None) is not None:
        ip = ws.client.host or ""
    ua = headers.get("user-agent") if hasattr(headers, "get") else None
    return request_client_meta(ip=ip, user_agent=ua)
