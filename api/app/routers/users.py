from __future__ import annotations

import re
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from psycopg.errors import UniqueViolation

from app import db
from app.audit import audit_admin
from app.password import hash_password
from app.security import require_admin
from app.sessions import revoke_admin_sessions

router = APIRouter(tags=["users"])

USERNAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,31}$")
MIN_PASSWORD_LEN = 8

FIXED_ROLES = [
    {
        "id": "admin",
        "name": "مدیر",
        "description": "حساب ورود به پنل. می‌تواند ناشران و کاربران را مدیریت کند و به استریم‌ها گوش دهد.",
    },
    {
        "id": "publisher",
        "name": "ناشر",
        "description": "اعتبارنامه دستگاه برای انتشار WHIP. ورود به پنل نیست — از بخش ناشران بسازید.",
    },
]


class CreateUserBody(BaseModel):
    username: str
    password: str


class PatchUserBody(BaseModel):
    username: str | None = None
    password: str | None = None


def public_user(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "username": row["username"],
        "role": "admin",
        "createdAt": row["created_at"],
    }


def _validate_username(raw: str) -> str:
    clean = raw.strip()
    if not clean:
        raise HTTPException(status_code=400, detail="نام کاربری الزامی است")
    if not USERNAME_RE.match(clean):
        raise HTTPException(
            status_code=400,
            detail="نام کاربری باید ۲ تا ۳۲ کاراکتر باشد: حروف، رقم، _، . یا -",
        )
    return clean


def _validate_password(password: str) -> str:
    if not password or len(password) < MIN_PASSWORD_LEN:
        raise HTTPException(
            status_code=400,
            detail=f"رمز عبور باید حداقل {MIN_PASSWORD_LEN} کاراکتر باشد",
        )
    return password


@router.get("/api/roles")
async def list_roles(_admin: dict = Depends(require_admin)):
    return {"roles": FIXED_ROLES}


@router.get("/api/users")
async def list_users(_admin: dict = Depends(require_admin)):
    rows = await db.fetch_all(
        """
        SELECT id, username, created_at
        FROM admins
        ORDER BY created_at ASC
        """
    )
    return {"users": [public_user(r) for r in rows]}


@router.post("/api/users", status_code=201)
async def create_user(body: CreateUserBody, admin: dict = Depends(require_admin)):
    username = _validate_username(body.username)
    password = _validate_password(body.password)
    password_hash = hash_password(password)
    user_id = str(uuid.uuid4())

    try:
        async with db.connection() as conn:
            cur = await conn.execute(
                """
                INSERT INTO admins (id, username, password_hash)
                VALUES (%s, %s, %s)
                RETURNING id, username, created_at
                """,
                (user_id, username, password_hash),
            )
            row = await cur.fetchone()
    except UniqueViolation:
        raise HTTPException(status_code=409, detail="این نام کاربری از قبل وجود دارد") from None

    await audit_admin(
        admin,
        category="user",
        action="user.create",
        message=f"ایجاد کاربر «{username}»",
        resource_type="admin",
        resource_id=user_id,
        resource_name=username,
    )
    return {"user": public_user(row)}


@router.patch("/api/users/{user_id}")
async def patch_user(
    user_id: str,
    body: PatchUserBody,
    admin: dict = Depends(require_admin),
):
    fields: list[str] = []
    values: list[Any] = []
    changed: list[str] = []

    if body.username is not None:
        fields.append("username = %s")
        values.append(_validate_username(body.username))
        changed.append("username")
    if body.password is not None:
        fields.append("password_hash = %s")
        values.append(hash_password(_validate_password(body.password)))
        changed.append("password")

    if not fields:
        raise HTTPException(status_code=400, detail="تغییری نیست")

    values.append(user_id)

    try:
        row = await db.fetch_one(
            f"""
            UPDATE admins SET {", ".join(fields)}
            WHERE id = %s
            RETURNING id, username, created_at
            """,
            tuple(values),
        )
    except UniqueViolation:
        raise HTTPException(status_code=409, detail="این نام کاربری از قبل وجود دارد") from None

    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    if "password" in changed:
        await revoke_admin_sessions(user_id, "password_change")

    action = "user.password_change" if changed == ["password"] else "user.update"
    await audit_admin(
        admin,
        category="user",
        action=action,
        message=f"ویرایش کاربر «{row['username']}» ({'، '.join(changed)})",
        resource_type="admin",
        resource_id=str(row["id"]),
        resource_name=row["username"],
        details={"changed": changed},
    )
    return {"user": public_user(row)}


@router.delete("/api/users/{user_id}")
async def delete_user(user_id: str, admin: dict = Depends(require_admin)):
    if str(admin.get("sub")) == user_id:
        raise HTTPException(status_code=400, detail="نمی‌توانید حساب خودتان را حذف کنید")

    count_row = await db.fetch_one("SELECT COUNT(*)::int AS n FROM admins")
    if count_row and count_row["n"] <= 1:
        raise HTTPException(status_code=400, detail="نمی‌توان آخرین مدیر را حذف کرد")

    existing = await db.fetch_one(
        "SELECT id, username FROM admins WHERE id = %s",
        (user_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    await revoke_admin_sessions(user_id, "user_deleted")
    deleted = await db.execute("DELETE FROM admins WHERE id = %s", (user_id,))
    if deleted == 0:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    await audit_admin(
        admin,
        category="user",
        action="user.delete",
        message=f"حذف کاربر «{existing['username']}»",
        resource_type="admin",
        resource_id=user_id,
        resource_name=existing["username"],
    )
    return {"ok": True}
