"""Admin audit log, login attempts, sessions, and device history."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query

from app import db
from app.security import require_admin
from app.sessions import public_session

router = APIRouter(prefix="/api/audit", tags=["audit"])

_MAX_LIMIT = 200


def _clamp_limit(limit: int) -> int:
    return max(1, min(int(limit or 50), _MAX_LIMIT))


def _clamp_offset(offset: int) -> int:
    return max(0, int(offset or 0))


def _parse_dt(value: str | None) -> datetime | None:
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def public_log(row: dict[str, Any]) -> dict[str, Any]:
    details = row.get("details") or {}
    if isinstance(details, str):
        details = {}
    return {
        "id": str(row["id"]),
        "createdAt": row.get("created_at"),
        "category": row.get("category"),
        "action": row.get("action"),
        "outcome": row.get("outcome"),
        "actorType": row.get("actor_type"),
        "actorId": row.get("actor_id"),
        "actorName": row.get("actor_name"),
        "sessionId": str(row["session_id"]) if row.get("session_id") else None,
        "ip": row.get("ip") or "",
        "userAgent": row.get("user_agent") or "",
        "deviceLabel": row.get("device_label") or "",
        "resourceType": row.get("resource_type"),
        "resourceId": row.get("resource_id"),
        "resourceName": row.get("resource_name"),
        "message": row.get("message") or "",
        "details": details,
    }


def _log_filters(
    *,
    category: str | None,
    action: str | None,
    outcome: str | None,
    actor: str | None,
    ip: str | None,
    q: str | None,
    date_from: str | None,
    date_to: str | None,
    extra_sql: str = "",
    extra_params: list[Any] | None = None,
) -> tuple[str, list[Any]]:
    clauses = ["TRUE"]
    params: list[Any] = []
    if extra_sql:
        clauses.append(extra_sql)
        params.extend(extra_params or [])
    if category:
        clauses.append("category = %s")
        params.append(category.strip())
    if action:
        clauses.append("action = %s")
        params.append(action.strip())
    if outcome:
        clauses.append("outcome = %s")
        params.append(outcome.strip())
    if actor:
        clauses.append("actor_name ILIKE %s")
        params.append(f"%{actor.strip()}%")
    if ip:
        clauses.append("ip ILIKE %s")
        params.append(f"%{ip.strip()}%")
    if q:
        like = f"%{q.strip()}%"
        clauses.append(
            "(message ILIKE %s OR actor_name ILIKE %s OR ip ILIKE %s OR resource_name ILIKE %s OR action ILIKE %s OR device_label ILIKE %s)"
        )
        params.extend([like, like, like, like, like, like])
    start = _parse_dt(date_from)
    if start:
        clauses.append("created_at >= %s")
        params.append(start)
    end = _parse_dt(date_to)
    if end:
        clauses.append("created_at <= %s")
        params.append(end)
    return " AND ".join(clauses), params


async def _list_logs(
    *,
    category: str | None,
    action: str | None,
    outcome: str | None,
    actor: str | None,
    ip: str | None,
    q: str | None,
    date_from: str | None,
    date_to: str | None,
    limit: int,
    offset: int,
    extra_sql: str = "",
    extra_params: list[Any] | None = None,
) -> dict[str, Any]:
    where, params = _log_filters(
        category=category,
        action=action,
        outcome=outcome,
        actor=actor,
        ip=ip,
        q=q,
        date_from=date_from,
        date_to=date_to,
        extra_sql=extra_sql,
        extra_params=extra_params,
    )
    limit = _clamp_limit(limit)
    offset = _clamp_offset(offset)
    total_row = await db.fetch_one(
        f"SELECT COUNT(*)::int AS n FROM audit_logs WHERE {where}",
        tuple(params),
    )
    rows = await db.fetch_all(
        f"""
        SELECT id, created_at, category, action, outcome,
               actor_type, actor_id, actor_name, session_id,
               ip, user_agent, device_label,
               resource_type, resource_id, resource_name,
               message, details
        FROM audit_logs
        WHERE {where}
        ORDER BY created_at DESC
        LIMIT %s OFFSET %s
        """,
        tuple([*params, limit, offset]),
    )
    return {
        "logs": [public_log(r) for r in rows],
        "total": int((total_row or {}).get("n") or 0),
        "limit": limit,
        "offset": offset,
    }


@router.get("/logs")
async def list_logs(
    _admin: dict = Depends(require_admin),
    category: str | None = Query(default=None),
    action: str | None = Query(default=None),
    outcome: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    ip: str | None = Query(default=None),
    q: str | None = Query(default=None),
    date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"),
    limit: int = Query(default=50),
    offset: int = Query(default=0),
):
    return await _list_logs(
        category=category,
        action=action,
        outcome=outcome,
        actor=actor,
        ip=ip,
        q=q,
        date_from=date_from,
        date_to=date_to,
        limit=limit,
        offset=offset,
    )


@router.get("/logins")
async def list_logins(
    _admin: dict = Depends(require_admin),
    outcome: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    ip: str | None = Query(default=None),
    q: str | None = Query(default=None),
    date_from: str | None = Query(default=None, alias="from"),
    date_to: str | None = Query(default=None, alias="to"),
    limit: int = Query(default=50),
    offset: int = Query(default=0),
):
    return await _list_logs(
        category="auth",
        action=None,
        outcome=outcome,
        actor=actor,
        ip=ip,
        q=q,
        date_from=date_from,
        date_to=date_to,
        limit=limit,
        offset=offset,
        extra_sql="action LIKE %s",
        extra_params=["auth.login.%"],
    )


@router.get("/sessions")
async def list_sessions(
    _admin: dict = Depends(require_admin),
    active: bool | None = Query(default=None),
    limit: int = Query(default=50),
    offset: int = Query(default=0),
):
    limit = _clamp_limit(limit)
    offset = _clamp_offset(offset)
    clauses = ["TRUE"]
    params: list[Any] = []
    if active is True:
        clauses.append("s.revoked_at IS NULL AND s.expires_at > NOW()")
    elif active is False:
        clauses.append("(s.revoked_at IS NOT NULL OR s.expires_at <= NOW())")
    where = " AND ".join(clauses)
    total_row = await db.fetch_one(
        f"SELECT COUNT(*)::int AS n FROM admin_sessions s WHERE {where}",
        tuple(params),
    )
    rows = await db.fetch_all(
        f"""
        SELECT s.id, s.admin_id, a.username, s.ip, s.user_agent, s.device_label,
               s.browser, s.os, s.device_type, s.created_at, s.last_seen_at,
               s.expires_at, s.revoked_at, s.revoke_reason
        FROM admin_sessions s
        JOIN admins a ON a.id = s.admin_id
        WHERE {where}
        ORDER BY s.created_at DESC
        LIMIT %s OFFSET %s
        """,
        tuple([*params, limit, offset]),
    )
    return {
        "sessions": [public_session(r) for r in rows],
        "total": int((total_row or {}).get("n") or 0),
        "limit": limit,
        "offset": offset,
    }


@router.get("/devices")
async def list_devices(
    _admin: dict = Depends(require_admin),
    limit: int = Query(default=50),
    offset: int = Query(default=0),
):
    publishers = await db.fetch_all(
        """
        SELECT id, username, label, enabled, device_connected,
               device_last_seen_at, device_last_error
        FROM publishers
        ORDER BY LOWER(COALESCE(NULLIF(label, ''), username))
        """
    )
    history = await _list_logs(
        category="device",
        action=None,
        outcome=None,
        actor=None,
        ip=None,
        q=None,
        date_from=None,
        date_to=None,
        limit=limit,
        offset=offset,
        extra_sql="action IN (%s, %s, %s, %s, %s)",
        extra_params=[
            "device.connect",
            "device.disconnect",
            "device.replaced",
            "device.hello",
            "device.auth.failure",
        ],
    )
    return {
        "publishers": [
            {
                "id": str(r["id"]),
                "username": r["username"],
                "label": r.get("label") or "",
                "enabled": bool(r.get("enabled")),
                "connected": bool(r.get("device_connected")),
                "lastSeenAt": r.get("device_last_seen_at"),
                "lastError": r.get("device_last_error"),
            }
            for r in publishers
        ],
        "history": history["logs"],
        "total": history["total"],
        "limit": history["limit"],
        "offset": history["offset"],
    }
