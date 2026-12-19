from __future__ import annotations

import logging
import traceback
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app import db
from app.audit import write_audit
from app.request_context import RequestContextMiddleware
from app.routers import audit, auth, device, mediamtx_auth, publishers, stt, users

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

_ready = False


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _ready
    try:
        logger.info("API starting…")
        # Import settings early so misconfig fails with a clear log line
        from app.config import get_settings

        settings = get_settings()
        logger.info(
            "Config OK domain=%s db=%s cookie_secure=%s",
            settings.domain,
            settings.db_target,
            settings.cookie_secure,
        )

        await db.init_pool()
        await db.wait_for_db()
        await db.migrate()
        await db.backfill_recording_keys()
        await db.backfill_unlock_expressions()
        bootstrapped = await db.bootstrap_admin()
        if bootstrapped:
            await write_audit(
                category="system",
                action="system.bootstrap_admin",
                outcome="success",
                actor_type="system",
                actor_name="system",
                message=f"ایجاد مدیر اولیه «{bootstrapped}»",
                details={"username": bootstrapped},
            )
        _ready = True
        await write_audit(
            category="system",
            action="system.start",
            outcome="success",
            actor_type="system",
            actor_name="system",
            message="سامانه راه‌اندازی شد",
            details={"domain": settings.domain},
        )
        logger.info("API ready")
    except Exception:
        logger.error("API startup failed:\n%s", traceback.format_exc())
        raise

    yield

    _ready = False
    try:
        await write_audit(
            category="system",
            action="system.stop",
            outcome="success",
            actor_type="system",
            actor_name="system",
            message="سامانه متوقف شد",
        )
    except Exception:  # noqa: BLE001
        logger.exception("Failed to write system.stop audit")
    await db.close_pool()


app = FastAPI(title="API پژواک", docs_url=None, redoc_url=None, lifespan=lifespan)
app.add_middleware(RequestContextMiddleware)


@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException):
    detail = exc.detail
    if isinstance(detail, dict):
        message = detail.get("error") or detail.get("msg") or str(detail)
    else:
        message = str(detail)
    return JSONResponse(status_code=exc.status_code, content={"error": message})


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(_request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=400,
        content={"error": "درخواست نامعتبر است", "details": exc.errors()},
    )


@app.get("/api/health")
async def health():
    if not _ready:
        return JSONResponse({"ok": False, "status": "starting"}, status_code=503)
    return {"ok": True}


app.include_router(auth.router)
app.include_router(publishers.router)
app.include_router(users.router)
app.include_router(audit.router)
app.include_router(mediamtx_auth.router)
app.include_router(device.router)
app.include_router(stt.router)
