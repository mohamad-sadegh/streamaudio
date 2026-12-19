"""Admin Persian speech-to-text endpoints."""

from __future__ import annotations

import asyncio
import logging
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app import db
from app import stt as stt_engine
from app.audit import audit_admin
from app.config import get_settings
from app.security import require_admin

logger = logging.getLogger(__name__)

router = APIRouter(tags=["stt"])

ALLOWED_SUFFIXES = {
    ".webm",
    ".wav",
    ".mp3",
    ".m4a",
    ".mp4",
    ".ogg",
    ".oga",
    ".opus",
    ".flac",
    ".aac",
    ".wma",
}


def _public_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": str(row["id"]),
        "text": row["text"],
        "source": row["source"],
        "filename": row.get("filename"),
        "durationMs": row.get("duration_ms"),
        "createdAt": row["created_at"],
    }


def _guess_suffix(filename: str | None, content_type: str | None) -> str:
    if filename:
        suffix = Path(filename).suffix.lower()
        if suffix in ALLOWED_SUFFIXES:
            return suffix
    ct = (content_type or "").lower()
    if "webm" in ct:
        return ".webm"
    if "wav" in ct:
        return ".wav"
    if "mpeg" in ct or "mp3" in ct:
        return ".mp3"
    if "mp4" in ct or "m4a" in ct or "aac" in ct:
        return ".m4a"
    if "ogg" in ct or "opus" in ct:
        return ".ogg"
    if "flac" in ct:
        return ".flac"
    return ".webm"


@router.get("/api/stt/status")
async def stt_status(_admin: dict = Depends(require_admin)):
    return stt_engine.status()


@router.get("/api/stt/transcripts")
async def list_transcripts(
    _admin: dict = Depends(require_admin),
    limit: int = 100,
):
    limit = max(1, min(limit, 500))
    rows = await db.fetch_all(
        """
        SELECT id, text, source, filename, duration_ms, created_at
        FROM stt_transcripts
        ORDER BY created_at DESC
        LIMIT %s
        """,
        (limit,),
    )
    return {"transcripts": [_public_row(r) for r in rows]}


@router.delete("/api/stt/transcripts/{transcript_id}")
async def delete_transcript(
    transcript_id: str,
    admin: dict = Depends(require_admin),
):
    try:
        uuid.UUID(transcript_id)
    except ValueError as err:
        raise HTTPException(status_code=400, detail="شناسه نامعتبر است") from err

    deleted = await db.execute(
        "DELETE FROM stt_transcripts WHERE id = %s",
        (transcript_id,),
    )
    if not deleted:
        raise HTTPException(status_code=404, detail="یافت نشد")
    await audit_admin(
        admin,
        category="stt",
        action="stt.delete",
        message="حذف متن گفتار",
        resource_type="transcript",
        resource_id=transcript_id,
    )
    return {"ok": True}


@router.post("/api/stt/transcribe")
async def transcribe(
    admin: dict = Depends(require_admin),
    audio: UploadFile = File(...),
    source: str = Form("file"),
    persist: str = Form("true"),
    filename: str | None = Form(None),
    duration_ms: int | None = Form(None),
):
    settings = get_settings()
    source_clean = (source or "file").strip().lower()
    if source_clean not in {"mic", "file"}:
        raise HTTPException(status_code=400, detail="منبع باید mic یا file باشد")

    should_persist = str(persist).strip().lower() in {"1", "true", "yes", "on"}
    display_name = (filename or audio.filename or "").strip() or None
    if display_name and len(display_name) > 255:
        display_name = display_name[:255]

    max_bytes = max(1, settings.stt_max_upload_mb) * 1024 * 1024
    chunks: list[bytes] = []
    total = 0
    while True:
        piece = await audio.read(1024 * 1024)
        if not piece:
            break
        total += len(piece)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"حجم فایل بیش از {settings.stt_max_upload_mb} مگابایت است",
            )
        chunks.append(piece)

    data = b"".join(chunks)
    if not data:
        raise HTTPException(status_code=400, detail="فایل صوتی خالی است")

    suffix = _guess_suffix(display_name or audio.filename, audio.content_type)

    try:
        text = await asyncio.to_thread(stt_engine.transcribe_bytes, data, suffix)
    except RuntimeError as err:
        raise HTTPException(status_code=503, detail=str(err)) from err
    except Exception as err:  # noqa: BLE001
        logger.exception("STT transcription failed")
        raise HTTPException(
            status_code=500,
            detail="تبدیل گفتار به متن ناموفق بود",
        ) from err

    text = (text or "").strip()
    row_out: dict[str, Any] | None = None

    if should_persist and text:
        admin_id = admin.get("sub")
        new_id = str(uuid.uuid4())
        await db.execute(
            """
            INSERT INTO stt_transcripts
              (id, admin_id, text, source, filename, duration_ms)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (
                new_id,
                admin_id,
                text,
                source_clean,
                display_name,
                duration_ms,
            ),
        )
        saved = await db.fetch_one(
            """
            SELECT id, text, source, filename, duration_ms, created_at
            FROM stt_transcripts
            WHERE id = %s
            """,
            (new_id,),
        )
        if saved:
            row_out = _public_row(saved)

    await audit_admin(
        admin,
        category="stt",
        action="stt.transcribe",
        message="تبدیل گفتار به متن",
        resource_type="transcript",
        resource_id=str(row_out["id"]) if row_out else None,
        resource_name=display_name,
        details={
            "source": source_clean,
            "filename": display_name,
            "durationMs": duration_ms,
            "persisted": bool(row_out),
            "empty": not bool(text),
        },
    )
    return {
        "text": text,
        "empty": not bool(text),
        "transcript": row_out,
    }
