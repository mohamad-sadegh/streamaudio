from __future__ import annotations

import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import db
from app.audit import write_audit
from app.device_info import request_client_meta
from app.password import verify_password
from app.publisher_inputs import match_publisher_path
from app.security import verify_listen_token

router = APIRouter(tags=["mediamtx"])
logger = logging.getLogger(__name__)


class MediaMtxAuthBody(BaseModel):
    user: str | None = ""
    password: str | None = ""
    token: str | None = ""
    ip: str | None = None
    action: str | None = None
    path: str | None = ""
    protocol: str | None = None
    id: str | None = None
    query: str | None = None
    userAgent: str | None = None


def _mtx_meta(body: MediaMtxAuthBody) -> dict:
    return request_client_meta(ip=body.ip or "", user_agent=body.userAgent)


async def _log_mtx(
    *,
    body: MediaMtxAuthBody,
    outcome: str,
    message: str,
    actor_type: str,
    actor_name: str | None,
    actor_id: str | None = None,
    reason: str | None = None,
) -> None:
    action = body.action or ""
    await write_audit(
        category="stream",
        action=f"mediamtx.{action or 'auth'}.{'allow' if outcome == 'success' else 'deny'}",
        outcome=outcome,
        actor_type=actor_type,
        actor_id=actor_id,
        actor_name=actor_name,
        resource_type="stream",
        resource_name=body.path or None,
        message=message,
        details={
            "action": action,
            "path": body.path,
            "protocol": body.protocol,
            "reason": reason,
        },
        meta=_mtx_meta(body),
    )


@router.post("/api/mediamtx/auth")
async def mediamtx_auth(body: MediaMtxAuthBody, request: Request):
    action = body.action or ""
    path = body.path or ""
    user = body.user or ""
    password = body.password or ""
    token = body.token or ""

    if not user and not password and not token:
        await _log_mtx(
            body=body,
            outcome="denied",
            message="احراز هویت مدیاسرور رد شد: اعتبارنامه نیست",
            actor_type="anonymous",
            actor_name=None,
            reason="missing_credentials",
        )
        return JSONResponse({"error": "credentials required"}, status_code=401)

    auth_user = user
    auth_pass = password
    if not auth_user and ":" in token:
        idx = token.index(":")
        auth_user = token[:idx]
        auth_pass = token[idx + 1 :]
    elif not auth_user and token:
        auth_user = "__listen__"
        auth_pass = token

    try:
        if action == "publish":
            return await _handle_publish(body, path, auth_user, auth_pass)
        if action in {"read", "playback"}:
            return await _handle_read(body, path, auth_user, auth_pass)
        await _log_mtx(
            body=body,
            outcome="denied",
            message=f"عملیات مدیاسرور رد شد: {action or 'نامشخص'}",
            actor_type="anonymous",
            actor_name=auth_user or None,
            reason="unknown_action",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)
    except Exception as err:  # noqa: BLE001
        logger.warning("mediamtx auth error: %s", err)
        await _log_mtx(
            body=body,
            outcome="failure",
            message="خطا در احراز هویت مدیاسرور",
            actor_type="anonymous",
            actor_name=auth_user or None,
            reason="exception",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)


async def _handle_publish(
    body: MediaMtxAuthBody, path: str, username: str, secret: str
) -> Response:
    if not username or not secret or not path.startswith("live/"):
        await _log_mtx(
            body=body,
            outcome="denied",
            message="انتشار استریم رد شد",
            actor_type="publisher",
            actor_name=username or None,
            reason="invalid_publish",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)

    pub = await db.fetch_one(
        """
        SELECT id, secret_hash, stream_path, enabled
        FROM publishers WHERE username = %s
        """,
        (username,),
    )
    if not pub or not pub["enabled"]:
        await _log_mtx(
            body=body,
            outcome="denied",
            message=f"انتشار استریم «{username}» رد شد",
            actor_type="publisher",
            actor_name=username,
            reason="disabled_or_unknown",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)
    if match_publisher_path(pub["stream_path"], path) is None:
        await _log_mtx(
            body=body,
            outcome="denied",
            message=f"مسیر انتشار «{username}» نامعتبر است",
            actor_type="publisher",
            actor_id=str(pub["id"]),
            actor_name=username,
            reason="path_mismatch",
        )
        return JSONResponse({"error": "path mismatch"}, status_code=403)
    if not verify_password(pub["secret_hash"], secret):
        await _log_mtx(
            body=body,
            outcome="failure",
            message=f"رمز انتشار «{username}» نادرست است",
            actor_type="publisher",
            actor_id=str(pub["id"]),
            actor_name=username,
            reason="bad_secret",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)
    await _log_mtx(
        body=body,
        outcome="success",
        message=f"شروع انتشار استریم «{username}»",
        actor_type="publisher",
        actor_id=str(pub["id"]),
        actor_name=username,
    )
    return JSONResponse({})


async def _handle_read(
    body: MediaMtxAuthBody, path: str, username: str, secret: str
) -> Response:
    if username != "__listen__" or not secret:
        await _log_mtx(
            body=body,
            outcome="denied",
            message="شنیدن استریم رد شد",
            actor_type="anonymous",
            actor_name=username or None,
            reason="invalid_listen",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)

    payload = verify_listen_token(secret)
    if payload.get("streamPath") != path:
        await _log_mtx(
            body=body,
            outcome="denied",
            message="مسیر شنیدن استریم نامعتبر است",
            actor_type="admin",
            actor_id=str(payload.get("adminId") or "") or None,
            actor_name="__listen__",
            reason="path_mismatch",
        )
        return JSONResponse({"error": "path mismatch"}, status_code=403)

    pub = await db.fetch_one(
        "SELECT enabled, stream_path FROM publishers WHERE id = %s",
        (payload["publisherId"],),
    )
    if not pub or not pub["enabled"]:
        await _log_mtx(
            body=body,
            outcome="denied",
            message="شنیدن استریم رد شد: ناشر غیرفعال",
            actor_type="admin",
            actor_id=str(payload.get("adminId") or "") or None,
            actor_name="__listen__",
            reason="publisher_disabled",
        )
        return JSONResponse({"error": "forbidden"}, status_code=403)
    if match_publisher_path(pub["stream_path"], path) is None:
        await _log_mtx(
            body=body,
            outcome="denied",
            message="مسیر شنیدن با ناشر هم‌خوان نیست",
            actor_type="admin",
            actor_id=str(payload.get("adminId") or "") or None,
            actor_name="__listen__",
            reason="path_mismatch",
        )
        return JSONResponse({"error": "path mismatch"}, status_code=403)

    await _log_mtx(
        body=body,
        outcome="success",
        message=f"مجوز شنیدن استریم {path}",
        actor_type="admin",
        actor_id=str(payload.get("adminId") or "") or None,
        actor_name="__listen__",
    )

    exp = payload.get("exp")
    expire_at = (
        datetime.fromtimestamp(exp, tz=timezone.utc).isoformat().replace("+00:00", "Z")
        if exp
        else None
    )
    return JSONResponse({"expireAt": expire_at} if expire_at else {})
