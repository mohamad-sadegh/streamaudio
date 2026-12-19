from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app import db
from app.audit import write_audit
from app.password import verify_password
from app.request_context import meta_from_request
from app.security import (
    clear_session_cookies,
    client_ip,
    generate_csrf,
    is_ip_allowed,
    require_admin,
    set_session_cookies,
    sign_session,
    verify_session,
)
from app.sessions import create_session, revoke_admin_sessions, revoke_session

router = APIRouter(prefix="/api/auth", tags=["auth"])

_login_hits: dict[str, deque[float]] = defaultdict(deque)
_LOGIN_LIMIT = 10
_LOGIN_WINDOW = 60.0


class LoginBody(BaseModel):
    username: str
    password: str


def _rate_limit_login(ip: str) -> None:
    now = time.monotonic()
    q = _login_hits[ip]
    while q and now - q[0] > _LOGIN_WINDOW:
        q.popleft()
    if len(q) >= _LOGIN_LIMIT:
        raise HTTPException(status_code=429, detail="تلاش‌های ورود بیش از حد")
    q.append(now)


async def _log_login(
    *,
    outcome: str,
    action: str,
    message: str,
    username: str,
    reason: str,
    admin_id: str | None = None,
    session_id: str | None = None,
) -> None:
    meta = meta_from_request()
    await write_audit(
        category="auth",
        action=action,
        outcome=outcome,
        actor_type="admin" if admin_id else "anonymous",
        actor_id=admin_id,
        actor_name=username or None,
        session_id=session_id,
        message=message,
        details={
            "reason": reason,
            "username": username,
            "device": meta.get("device_label"),
            "browser": meta.get("browser"),
            "os": meta.get("os"),
            "deviceType": meta.get("device_type"),
        },
        meta=meta,
    )


@router.post("/login")
async def login(body: LoginBody, request: Request, response: Response):
    meta = meta_from_request(request)
    ip = client_ip(request)
    username = body.username.strip()
    password = body.password

    if not is_ip_allowed(ip):
        await _log_login(
            outcome="denied",
            action="auth.login.denied",
            message=f"ورود رد شد: IP غیرمجاز ({ip or 'نامشخص'})",
            username=username,
            reason="ip_not_allowed",
        )
        raise HTTPException(status_code=403, detail="ورود از این IP مجاز نیست")

    try:
        _rate_limit_login(ip)
    except HTTPException:
        await _log_login(
            outcome="denied",
            action="auth.login.denied",
            message=f"ورود رد شد: تلاش بیش از حد از {ip or 'IP نامشخص'}",
            username=username,
            reason="rate_limited",
        )
        raise

    if not username or not password:
        await _log_login(
            outcome="failure",
            action="auth.login.failure",
            message="ورود ناموفق: نام کاربری یا رمز عبور خالی",
            username=username,
            reason="missing_credentials",
        )
        raise HTTPException(status_code=400, detail="نام کاربری و رمز عبور الزامی است")

    admin = await db.fetch_one(
        "SELECT id, username, password_hash FROM admins WHERE username = %s",
        (username,),
    )
    if not admin or not verify_password(admin["password_hash"], password):
        await _log_login(
            outcome="failure",
            action="auth.login.failure",
            message=f"ورود ناموفق برای «{username}»",
            username=username,
            reason="bad_credentials",
        )
        raise HTTPException(status_code=401, detail="اطلاعات ورود نادرست است")

    admin_id = str(admin["id"])
    revoked = await revoke_admin_sessions(admin_id, "login")
    session_id = await create_session(
        admin_id=admin_id,
        ip=meta.get("ip") or ip,
        user_agent=meta.get("user_agent") or "",
        device_label=meta.get("device_label") or "",
        browser=meta.get("browser") or "",
        os_name=meta.get("os") or "",
        device_type=meta.get("device_type") or "unknown",
    )

    session_token = sign_session(
        {
            "typ": "admin",
            "sub": admin_id,
            "username": admin["username"],
            "jti": session_id,
        }
    )
    csrf = generate_csrf()
    set_session_cookies(response, session_token, csrf)

    await _log_login(
        outcome="success",
        action="auth.login.success",
        message=f"ورود موفق «{admin['username']}» از {meta.get('device_label') or 'دستگاه نامشخص'}",
        username=admin["username"],
        reason="ok",
        admin_id=admin_id,
        session_id=session_id,
    )
    if revoked:
        await write_audit(
            category="session",
            action="session.revoked_previous",
            outcome="success",
            actor_type="admin",
            actor_id=admin_id,
            actor_name=admin["username"],
            session_id=session_id,
            message=f"{revoked} نشست قبلی «{admin['username']}» باطل شد",
            details={"revokedCount": revoked, "reason": "login"},
            meta=meta,
        )

    return {
        "ok": True,
        "username": admin["username"],
        "id": admin_id,
    }


@router.post("/logout")
async def logout(request: Request, response: Response):
    from app.config import get_settings

    settings_token = request.cookies.get(get_settings().cookie_name)
    admin_id = None
    username = None
    session_id = None
    if settings_token:
        try:
            payload = verify_session(settings_token)
            if payload.get("typ") == "admin":
                admin_id = str(payload.get("sub") or "") or None
                username = str(payload.get("username") or "") or None
                session_id = str(payload.get("jti") or "") or None
        except Exception:  # noqa: BLE001
            pass
    if session_id:
        await revoke_session(session_id, "logout")
    await write_audit(
        category="auth",
        action="auth.logout",
        outcome="success",
        actor_type="admin" if admin_id else "anonymous",
        actor_id=admin_id,
        actor_name=username,
        session_id=session_id,
        message=f"خروج «{username}»" if username else "خروج از پنل",
    )
    clear_session_cookies(response)
    return {"ok": True}


@router.get("/me")
async def me(admin: dict = Depends(require_admin)):
    return {"username": admin.get("username"), "id": admin.get("sub")}
