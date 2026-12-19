from __future__ import annotations

import asyncio
import logging
import uuid
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator

from psycopg.conninfo import make_conninfo
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.config import get_settings
from app.password import hash_password

logger = logging.getLogger(__name__)

pool: AsyncConnectionPool | None = None


async def init_pool() -> AsyncConnectionPool:
    global pool
    settings = get_settings()
    logger.info("Connecting to Postgres at %s", settings.db_target)
    conninfo = make_conninfo(**settings.psycopg_kwargs())
    pool = AsyncConnectionPool(
        conninfo=conninfo,
        min_size=1,
        max_size=10,
        kwargs={
            "row_factory": dict_row,
            "autocommit": True,
        },
        open=False,
        timeout=10,
    )
    await pool.open(wait=True, timeout=60)
    return pool


async def close_pool() -> None:
    global pool
    if pool is not None:
        await pool.close()
        pool = None


def get_pool() -> AsyncConnectionPool:
    if pool is None:
        raise RuntimeError("Database pool is not initialized")
    return pool


async def wait_for_db(attempts: int = 30, delay_s: float = 2.0) -> None:
    last_err: Exception | None = None
    for i in range(1, attempts + 1):
        try:
            async with get_pool().connection() as conn:
                await conn.execute("SELECT 1")
            logger.info("Connected to Postgres")
            return
        except Exception as err:  # noqa: BLE001
            last_err = err
            logger.warning(
                "Postgres not ready (attempt %s/%s): %s", i, attempts, err
            )
            await asyncio.sleep(delay_s)
    assert last_err is not None
    raise last_err


async def migrate() -> None:
    async with get_pool().connection() as conn:
        await conn.execute(
            """
            CREATE TABLE IF NOT EXISTS admins (
              id UUID PRIMARY KEY,
              username TEXT NOT NULL UNIQUE,
              password_hash TEXT NOT NULL,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS publishers (
              id UUID PRIMARY KEY,
              username TEXT NOT NULL UNIQUE,
              label TEXT NOT NULL DEFAULT '',
              secret_hash TEXT NOT NULL,
              stream_path TEXT NOT NULL UNIQUE,
              enabled BOOLEAN NOT NULL DEFAULT TRUE,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS publishers_enabled_idx ON publishers (enabled);

            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS desired_mode TEXT NOT NULL DEFAULT 'idle';
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS actual_mode TEXT NOT NULL DEFAULT 'idle';
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS device_connected BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS device_last_seen_at TIMESTAMPTZ;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS device_last_error TEXT;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS selected_inputs JSONB NOT NULL DEFAULT '[]'::jsonb;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS available_inputs JSONB NOT NULL DEFAULT '[]'::jsonb;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS noise_reduction BOOLEAN NOT NULL DEFAULT TRUE;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS noise_filter_level INTEGER NOT NULL DEFAULT 70;
            UPDATE publishers
              SET noise_filter_level = 0
              WHERE noise_reduction = FALSE AND noise_filter_level <> 0;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS recording_schedule JSONB NOT NULL DEFAULT '{}'::jsonb;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS upload_schedule JSONB NOT NULL DEFAULT '{}'::jsonb;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS recording_private_key TEXT;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS unlock_expression TEXT NOT NULL DEFAULT '';
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS desired_video BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS actual_video BOOLEAN NOT NULL DEFAULT FALSE;
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS video_facing TEXT NOT NULL DEFAULT 'back';
            ALTER TABLE publishers
              ADD COLUMN IF NOT EXISTS video_last_error TEXT;

            CREATE TABLE IF NOT EXISTS recording_files (
              id UUID PRIMARY KEY,
              publisher_id UUID NOT NULL REFERENCES publishers(id) ON DELETE CASCADE,
              filename TEXT NOT NULL,
              rel_path TEXT NOT NULL,
              size_bytes BIGINT NOT NULL DEFAULT 0,
              sha256 TEXT,
              started_at TIMESTAMPTZ,
              ended_at TIMESTAMPTZ,
              uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              UNIQUE (publisher_id, filename)
            );

            CREATE INDEX IF NOT EXISTS recording_files_publisher_idx
              ON recording_files (publisher_id, uploaded_at DESC);

            ALTER TABLE recording_files
              ADD COLUMN IF NOT EXISTS encrypted BOOLEAN NOT NULL DEFAULT FALSE;

            CREATE TABLE IF NOT EXISTS stt_transcripts (
              id UUID PRIMARY KEY,
              admin_id UUID REFERENCES admins(id) ON DELETE SET NULL,
              text TEXT NOT NULL,
              source TEXT NOT NULL DEFAULT 'file',
              filename TEXT,
              duration_ms INTEGER,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS stt_transcripts_created_idx
              ON stt_transcripts (created_at DESC);

            CREATE TABLE IF NOT EXISTS admin_sessions (
              id UUID PRIMARY KEY,
              admin_id UUID NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
              ip TEXT NOT NULL DEFAULT '',
              user_agent TEXT NOT NULL DEFAULT '',
              device_label TEXT NOT NULL DEFAULT '',
              browser TEXT NOT NULL DEFAULT '',
              os TEXT NOT NULL DEFAULT '',
              device_type TEXT NOT NULL DEFAULT 'unknown',
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              expires_at TIMESTAMPTZ NOT NULL,
              revoked_at TIMESTAMPTZ,
              revoke_reason TEXT
            );

            CREATE INDEX IF NOT EXISTS admin_sessions_admin_revoked_idx
              ON admin_sessions (admin_id, revoked_at);
            CREATE INDEX IF NOT EXISTS admin_sessions_expires_idx
              ON admin_sessions (expires_at);

            CREATE TABLE IF NOT EXISTS audit_logs (
              id UUID PRIMARY KEY,
              created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
              category TEXT NOT NULL,
              action TEXT NOT NULL,
              outcome TEXT NOT NULL DEFAULT 'success',
              actor_type TEXT NOT NULL DEFAULT 'anonymous',
              actor_id TEXT,
              actor_name TEXT,
              session_id UUID,
              ip TEXT NOT NULL DEFAULT '',
              user_agent TEXT NOT NULL DEFAULT '',
              device_label TEXT NOT NULL DEFAULT '',
              resource_type TEXT,
              resource_id TEXT,
              resource_name TEXT,
              message TEXT NOT NULL DEFAULT '',
              details JSONB NOT NULL DEFAULT '{}'::jsonb
            );

            CREATE INDEX IF NOT EXISTS audit_logs_created_idx
              ON audit_logs (created_at DESC);
            CREATE INDEX IF NOT EXISTS audit_logs_category_idx
              ON audit_logs (category, created_at DESC);
            CREATE INDEX IF NOT EXISTS audit_logs_action_idx
              ON audit_logs (action, created_at DESC);
            CREATE INDEX IF NOT EXISTS audit_logs_actor_name_idx
              ON audit_logs (actor_name);
            CREATE INDEX IF NOT EXISTS audit_logs_ip_idx
              ON audit_logs (ip);
            """
        )
    logger.info("Migrations applied")


async def backfill_recording_keys() -> None:
    """One X25519 private key per publisher. Never returned to the phone or admin JSON."""
    from app.recording_crypto import generate_private_b64

    rows = await fetch_all(
        """
        SELECT id FROM publishers
        WHERE recording_private_key IS NULL OR recording_private_key = ''
        """
    )
    for row in rows:
        await execute(
            """
            UPDATE publishers
            SET recording_private_key = %s
            WHERE id = %s
              AND (recording_private_key IS NULL OR recording_private_key = '')
            """,
            (generate_private_b64(), str(row["id"])),
        )
    if rows:
        logger.info("Backfilled recording keys for %s publishers", len(rows))


async def backfill_unlock_expressions() -> None:
    """Ensure every publisher has a Calculator unlock expression."""
    import random

    rows = await fetch_all(
        """
        SELECT id FROM publishers
        WHERE unlock_expression IS NULL OR unlock_expression = ''
        """
    )
    for row in rows:
        expression = f"{random.randint(10, 9999)}+{random.randint(10, 999)}"
        await execute(
            """
            UPDATE publishers
            SET unlock_expression = %s
            WHERE id = %s
              AND (unlock_expression IS NULL OR unlock_expression = '')
            """,
            (expression, str(row["id"])),
        )
    if rows:
        logger.info("Backfilled unlock expressions for %s publishers", len(rows))


async def bootstrap_admin() -> str | None:
    settings = get_settings()
    async with get_pool().connection() as conn:
        cur = await conn.execute("SELECT id FROM admins LIMIT 1")
        existing = await cur.fetchone()
        if existing:
            logger.info("Admin already exists — skip bootstrap")
            return None

        if not settings.admin_bootstrap_password:
            raise RuntimeError(
                "No admin exists and ADMIN_BOOTSTRAP_PASSWORD is not set"
            )

        password_hash = hash_password(settings.admin_bootstrap_password)
        await conn.execute(
            """
            INSERT INTO admins (id, username, password_hash)
            VALUES (%s, %s, %s)
            """,
            (str(uuid.uuid4()), settings.admin_bootstrap_user, password_hash),
        )
        logger.info("Bootstrapped admin user: %s", settings.admin_bootstrap_user)
        return settings.admin_bootstrap_user


async def fetch_one(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> dict | None:
    async with get_pool().connection() as conn:
        cur = await conn.execute(sql, params)
        return await cur.fetchone()


async def fetch_all(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> list[dict]:
    async with get_pool().connection() as conn:
        cur = await conn.execute(sql, params)
        rows = await cur.fetchall()
        return list(rows)


async def execute(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> int:
    async with get_pool().connection() as conn:
        cur = await conn.execute(sql, params)
        return cur.rowcount or 0


@asynccontextmanager
async def connection() -> AsyncIterator[Any]:
    async with get_pool().connection() as conn:
        yield conn
