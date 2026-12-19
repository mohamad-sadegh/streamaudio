"""Persistent audit trail. Write failures never break the request path."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any

from app import db
from app.request_context import meta_from_request

logger = logging.getLogger(__name__)

_REDACT_KEYS = {
    "password",
    "secret",
    "token",
    "csrf",
    "authorization",
    "private_key",
    "privatekey",
    "secret_hash",
    "password_hash",
    "recording_private_key",
    "jwt",
    "cookie",
}


def _clip(value: str | None, limit: int) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    return text[:limit]


def redact_details(details: dict[str, Any] | None) -> dict[str, Any]:
    if not details:
        return {}
    clean: dict[str, Any] = {}
    for key, value in details.items():
        lowered = str(key).lower()
        if lowered in _REDACT_KEYS or any(part in lowered for part in ("password", "secret", "token")):
            continue
        if isinstance(value, dict):
            clean[key] = redact_details(value)
        else:
            clean[key] = value
    return clean


async def write_audit(
    *,
    category: str,
    action: str,
    message: str,
    outcome: str = "success",
    actor_type: str = "anonymous",
    actor_id: str | None = None,
    actor_name: str | None = None,
    session_id: str | None = None,
    resource_type: str | None = None,
    resource_id: str | None = None,
    resource_name: str | None = None,
    details: dict[str, Any] | None = None,
    ip: str | None = None,
    user_agent: str | None = None,
    device_label: str | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    try:
        client = meta or meta_from_request()
        payload = redact_details(details)
        await db.execute(
            """
            INSERT INTO audit_logs (
              id, category, action, outcome,
              actor_type, actor_id, actor_name, session_id,
              ip, user_agent, device_label,
              resource_type, resource_id, resource_name,
              message, details
            )
            VALUES (
              %s, %s, %s, %s,
              %s, %s, %s, %s,
              %s, %s, %s,
              %s, %s, %s,
              %s, %s::jsonb
            )
            """,
            (
                str(uuid.uuid4()),
                category[:32],
                action[:80],
                outcome[:16],
                actor_type[:32],
                _clip(actor_id, 64),
                _clip(actor_name, 120),
                session_id if session_id else None,
                (ip if ip is not None else client.get("ip") or "")[:64],
                (user_agent if user_agent is not None else client.get("user_agent") or "")[:512],
                (device_label if device_label is not None else client.get("device_label") or "")[:160],
                _clip(resource_type, 40),
                _clip(resource_id, 64),
                _clip(resource_name, 160),
                (message or "")[:400],
                json.dumps(payload, ensure_ascii=False, default=str),
            ),
        )
    except Exception:  # noqa: BLE001
        logger.exception("Failed to write audit log action=%s", action)


def admin_actor(admin: dict[str, Any] | None) -> dict[str, str | None]:
    admin = admin or {}
    return {
        "actor_type": "admin",
        "actor_id": str(admin.get("sub") or "") or None,
        "actor_name": str(admin.get("username") or "") or None,
        "session_id": str(admin.get("jti") or admin.get("session_id") or "") or None,
    }


async def audit_admin(
    admin: dict[str, Any] | None,
    *,
    category: str,
    action: str,
    message: str,
    outcome: str = "success",
    resource_type: str | None = None,
    resource_id: str | None = None,
    resource_name: str | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    actor = admin_actor(admin)
    await write_audit(
        category=category,
        action=action,
        message=message,
        outcome=outcome,
        actor_type=actor["actor_type"] or "admin",
        actor_id=actor["actor_id"],
        actor_name=actor["actor_name"],
        session_id=actor["session_id"],
        resource_type=resource_type,
        resource_id=resource_id,
        resource_name=resource_name,
        details=details,
    )


def mode_action_label(mode: str) -> tuple[str, str]:
    if mode == "idle":
        return "stream.stop", "توقف"
    if mode == "streaming":
        return "stream.start", "شروع استریم"
    if mode == "recording":
        return "stream.start", "شروع ضبط"
    if mode == "both":
        return "stream.start", "شروع استریم و ضبط"
    return "stream.desired_mode", f"تغییر حالت به {mode}"
