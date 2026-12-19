"""Server-side admin sessions. At most one live session per account."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from app import db
from app.config import get_settings

_TOUCH_SECONDS = 60


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def create_session(
    *,
    admin_id: str,
    ip: str,
    user_agent: str,
    device_label: str,
    browser: str,
    os_name: str,
    device_type: str,
) -> str:
    settings = get_settings()
    session_id = str(uuid.uuid4())
    expires_at = _now() + timedelta(seconds=settings.session_ttl_seconds)
    await db.execute(
        """
        INSERT INTO admin_sessions (
          id, admin_id, ip, user_agent, device_label, browser, os, device_type,
          created_at, last_seen_at, expires_at
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW(), %s)
        """,
        (
            session_id,
            admin_id,
            (ip or "")[:64],
            (user_agent or "")[:512],
            (device_label or "")[:160],
            (browser or "")[:80],
            (os_name or "")[:80],
            (device_type or "unknown")[:32],
            expires_at,
        ),
    )
    return session_id


async def get_live_session(session_id: str) -> dict[str, Any] | None:
    if not session_id:
        return None
    try:
        uuid.UUID(str(session_id))
    except ValueError:
        return None
    return await db.fetch_one(
        """
        SELECT id, admin_id, ip, user_agent, device_label, browser, os, device_type,
               created_at, last_seen_at, expires_at, revoked_at, revoke_reason
        FROM admin_sessions
        WHERE id = %s
          AND revoked_at IS NULL
          AND expires_at > NOW()
        """,
        (session_id,),
    )


async def touch_session(session: dict[str, Any]) -> None:
    last_seen = session.get("last_seen_at")
    if isinstance(last_seen, datetime):
        seen = last_seen if last_seen.tzinfo else last_seen.replace(tzinfo=timezone.utc)
        if (_now() - seen).total_seconds() < _TOUCH_SECONDS:
            return
    await db.execute(
        "UPDATE admin_sessions SET last_seen_at = NOW() WHERE id = %s AND revoked_at IS NULL",
        (str(session["id"]),),
    )


async def revoke_session(session_id: str, reason: str) -> int:
    if not session_id:
        return 0
    return await db.execute(
        """
        UPDATE admin_sessions
        SET revoked_at = NOW(), revoke_reason = %s
        WHERE id = %s AND revoked_at IS NULL
        """,
        (reason[:40], session_id),
    )


async def revoke_admin_sessions(
    admin_id: str,
    reason: str,
    *,
    except_id: str | None = None,
) -> int:
    if except_id:
        return await db.execute(
            """
            UPDATE admin_sessions
            SET revoked_at = NOW(), revoke_reason = %s
            WHERE admin_id = %s
              AND revoked_at IS NULL
              AND id <> %s
            """,
            (reason[:40], admin_id, except_id),
        )
    return await db.execute(
        """
        UPDATE admin_sessions
        SET revoked_at = NOW(), revoke_reason = %s
        WHERE admin_id = %s AND revoked_at IS NULL
        """,
        (reason[:40], admin_id),
    )


def public_session(row: dict[str, Any]) -> dict[str, Any]:
    revoked = row.get("revoked_at") is not None
    expired = False
    expires = row.get("expires_at")
    if isinstance(expires, datetime):
        exp = expires if expires.tzinfo else expires.replace(tzinfo=timezone.utc)
        expired = exp <= _now()
    active = (not revoked) and (not expired)
    return {
        "id": str(row["id"]),
        "adminId": str(row["admin_id"]),
        "username": row.get("username"),
        "ip": row.get("ip") or "",
        "userAgent": row.get("user_agent") or "",
        "deviceLabel": row.get("device_label") or "",
        "browser": row.get("browser") or "",
        "os": row.get("os") or "",
        "deviceType": row.get("device_type") or "",
        "createdAt": row.get("created_at"),
        "lastSeenAt": row.get("last_seen_at"),
        "expiresAt": row.get("expires_at"),
        "revokedAt": row.get("revoked_at"),
        "revokeReason": row.get("revoke_reason"),
        "active": active,
    }
