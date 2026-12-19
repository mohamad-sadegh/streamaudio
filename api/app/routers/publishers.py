from __future__ import annotations

import json
import logging
import os
import random
import re
import tempfile
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from pydantic import BaseModel, Field
from psycopg.errors import UniqueViolation

from app import db
from app.config import get_settings
from app.control_modes import normalize_mode
from app.control_hub import hub
from app.device_state import device_state
from app.mediamtx import list_paths, path_online_map
from app.password import hash_password
from app.recording_crypto import generate_private_b64, open_sae
from app.publisher_inputs import (
    MAX_INPUTS,
    clamp_gain,
    clamp_volume,
    normalize_video_facing,
    parse_selected_inputs,
    selected_inputs_json,
    slot_stream_path,
    validate_selected_inputs,
    video_stream_path,
)
from app.recordings_store import (
    absolute_path,
    delete_file,
    delete_files,
    parse_segment_times,
    remove_publisher_files,
)
from app.routers.device import (
    set_desired_mode,
    set_desired_video,
    set_selected_inputs,
    set_slot_desired_mode,
)
from app.schedules import (
    parse_recording_schedule,
    parse_upload_schedule,
    schedules_json,
    validate_recording_schedule,
    validate_upload_schedule,
)
from app.audit import audit_admin, mode_action_label
from app.security import generate_secret, require_admin, sign_listen_token

router = APIRouter(tags=["publishers"])
logger = logging.getLogger(__name__)

USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")

PUBLISHER_COLUMNS = """
    id, username, label, stream_path, enabled,
    desired_mode, actual_mode, device_connected,
    device_last_seen_at, device_last_error, selected_inputs,
    available_inputs, noise_reduction, noise_filter_level,
    recording_schedule, upload_schedule, unlock_expression,
    desired_video, actual_video, video_facing, video_last_error,
    created_at, updated_at
"""


def clamp_noise_filter_level(value, default: int = 70) -> int:
    try:
        return max(0, min(100, int(value)))
    except (TypeError, ValueError):
        return default


def noise_filter_level_from_row(row: dict) -> int:
    if row is None:
        return 70
    if "noise_filter_level" in row and row.get("noise_filter_level") is not None:
        return clamp_noise_filter_level(row.get("noise_filter_level"))
    return 70 if bool(row.get("noise_reduction", True)) else 0


def generate_unlock_expression() -> str:
    """Math-looking unlock key, e.g. 84+27 — typed on the Calculator cover then =."""
    left = random.randint(10, 9999)
    right = random.randint(10, 999)
    return f"{left}+{right}"


class CreatePublisherBody(BaseModel):
    username: str
    label: str | None = None


class PatchPublisherBody(BaseModel):
    label: str | None = None
    enabled: bool | None = None
    noiseReduction: bool | None = None
    noiseFilterLevel: int | None = None
    unlockExpression: str | None = None


class DesiredModeBody(BaseModel):
    mode: str


class SelectedInputBody(BaseModel):
    deviceId: int
    label: str | None = None
    slot: int | None = None
    desiredMode: str | None = None
    gain: float | None = None
    volume: float | None = None


class SetInputsBody(BaseModel):
    inputs: list[SelectedInputBody] = Field(default_factory=list)


class ListenLevelsBody(BaseModel):
    gain: float | None = None
    volume: float | None = None


class ListenTokenBody(BaseModel):
    slot: int | None = None
    kind: str | None = None


class SetVideoBody(BaseModel):
    enabled: bool
    facing: str | None = None


class RecordingScheduleBody(BaseModel):
    enabled: bool = False
    startTime: str
    endTime: str
    splitMinutes: int = 30
    deviceIds: list[int] = Field(default_factory=list)


class UploadScheduleBody(BaseModel):
    enabled: bool = False
    uploadTime: str
    syncFromDate: str


def _any_slot_online(stream_path: str, online: dict[str, bool]) -> bool:
    if online.get(stream_path):
        return True
    if online.get(video_stream_path(stream_path)):
        return True
    prefix = stream_path.rstrip("/") + "/s"
    return any(
        name.startswith(prefix) and online.get(name)
        for name in online
    )


def public_publisher(
    row: dict[str, Any],
    secret_plain: str | None = None,
    online: bool = False,
    *,
    include_detail: bool = False,
) -> dict[str, Any]:
    settings = get_settings()
    stream_path = row["stream_path"]
    selected = parse_selected_inputs(row.get("selected_inputs"))
    out: dict[str, Any] = {
        "id": str(row["id"]),
        "username": row["username"],
        "label": row["label"],
        "streamPath": stream_path,
        "enabled": row["enabled"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "online": online,
        "desiredMode": normalize_mode(row.get("desired_mode")) or "idle",
        "actualMode": normalize_mode(row.get("actual_mode")) or "idle",
        "deviceConnected": bool(row.get("device_connected")),
        "deviceLastError": row.get("device_last_error"),
        "deviceLastSeenAt": row.get("device_last_seen_at"),
        "selectedInputs": selected,
        "noiseFilterLevel": noise_filter_level_from_row(row),
        "noiseReduction": noise_filter_level_from_row(row) > 0,
        "recordingSchedule": parse_recording_schedule(row.get("recording_schedule")),
        "uploadSchedule": parse_upload_schedule(row.get("upload_schedule")),
        "unlockExpression": (row.get("unlock_expression") or "").strip(),
        "desiredVideo": bool(row.get("desired_video")),
        "actualVideo": bool(row.get("actual_video")),
        "videoFacing": normalize_video_facing(row.get("video_facing")),
        "videoLastError": row.get("video_last_error"),
        "videoStreamPath": video_stream_path(stream_path),
        "videoWhipUrl": f"https://{settings.domain}/{video_stream_path(stream_path)}/whip",
        "videoWhepUrl": f"https://{settings.domain}/{video_stream_path(stream_path)}/whep",
        "whipUrl": f"https://{settings.domain}/{stream_path}/whip",
        "whepUrl": f"https://{settings.domain}/{stream_path}/whep",
        "maxInputs": MAX_INPUTS,
    }
    if secret_plain is not None:
        out["secret"] = secret_plain
    if include_detail:
        pub_id = str(row["id"])
        live_available = device_state.get_available(pub_id)
        if live_available:
            out["availableInputs"] = live_available
        else:
            raw_available = row.get("available_inputs")
            if isinstance(raw_available, list):
                out["availableInputs"] = raw_available
            elif isinstance(raw_available, str):
                try:
                    parsed = json.loads(raw_available)
                    out["availableInputs"] = parsed if isinstance(parsed, list) else []
                except json.JSONDecodeError:
                    out["availableInputs"] = []
            else:
                out["availableInputs"] = []
        out["actualInputs"] = device_state.get_actual(pub_id)
        out["telemetry"] = device_state.get_telemetry(pub_id)
        out["slotPaths"] = {
            str(item["slot"]): slot_stream_path(stream_path, item["slot"])
            for item in selected
        }
    return out


@router.get("/api/publishers")
async def list_publishers(_admin: dict = Depends(require_admin)):
    rows = await db.fetch_all(
        f"""
        SELECT {PUBLISHER_COLUMNS}
        FROM publishers
        ORDER BY created_at DESC
        """
    )
    online: dict[str, bool] = {}
    try:
        online = path_online_map(await list_paths())
    except Exception as err:  # noqa: BLE001
        logger.warning("MediaMTX path list failed: %s", err)

    return {
        "publishers": [
            public_publisher(
                r,
                online=_any_slot_online(r["stream_path"], online),
            )
            for r in rows
        ]
    }


@router.get("/api/publishers/{publisher_id}")
async def get_publisher(publisher_id: str, _admin: dict = Depends(require_admin)):
    row = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    online: dict[str, bool] = {}
    try:
        online = path_online_map(await list_paths())
    except Exception as err:  # noqa: BLE001
        logger.warning("MediaMTX path list failed: %s", err)

    return {
        "publisher": public_publisher(
            row,
            online=_any_slot_online(row["stream_path"], online),
            include_detail=True,
        )
    }


@router.post("/api/publishers", status_code=201)
async def create_publisher(
    body: CreatePublisherBody, admin: dict = Depends(require_admin)
):
    clean_user = body.username.strip().lower()
    if not clean_user:
        raise HTTPException(status_code=400, detail="نام کاربری الزامی است")
    if not USERNAME_RE.match(clean_user):
        raise HTTPException(
            status_code=400,
            detail="نام کاربری باید ۲ تا ۳۲ کاراکتر باشد: حروف کوچک، رقم، _ یا -",
        )

    pub_id = str(uuid.uuid4())
    stream_path = f"live/{pub_id}"
    secret = generate_secret(32)
    secret_hash = hash_password(secret)
    label_text = (body.label or "").strip()[:120]
    recording_private_key = generate_private_b64()
    unlock_expression = generate_unlock_expression()

    try:
        async with db.connection() as conn:
            cur = await conn.execute(
                f"""
                INSERT INTO publishers (
                  id, username, label, secret_hash, stream_path,
                  recording_private_key, unlock_expression
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING {PUBLISHER_COLUMNS}
                """,
                (
                    pub_id,
                    clean_user,
                    label_text,
                    secret_hash,
                    stream_path,
                    recording_private_key,
                    unlock_expression,
                ),
            )
            row = await cur.fetchone()
    except UniqueViolation:
        raise HTTPException(status_code=409, detail="این نام کاربری از قبل وجود دارد") from None

    await audit_admin(
        admin,
        category="publisher",
        action="publisher.create",
        message=f"ایجاد ناشر «{clean_user}»",
        resource_type="publisher",
        resource_id=pub_id,
        resource_name=clean_user,
        details={"label": label_text},
    )
    return {"publisher": public_publisher(row, secret, False)}


@router.patch("/api/publishers/{publisher_id}")
async def patch_publisher(
    publisher_id: str,
    body: PatchPublisherBody,
    admin: dict = Depends(require_admin),
):
    fields: list[str] = []
    values: list[Any] = []
    noise_changed = False
    unlock_changed = False
    unlock_value = ""

    if body.label is not None:
        fields.append("label = %s")
        values.append(body.label.strip()[:120])
    if body.enabled is not None:
        fields.append("enabled = %s")
        values.append(body.enabled)
    if body.noiseFilterLevel is not None:
        level = clamp_noise_filter_level(body.noiseFilterLevel)
        fields.append("noise_filter_level = %s")
        values.append(level)
        fields.append("noise_reduction = %s")
        values.append(level > 0)
        noise_changed = True
    elif body.noiseReduction is not None:
        level = 70 if body.noiseReduction else 0
        fields.append("noise_filter_level = %s")
        values.append(level)
        fields.append("noise_reduction = %s")
        values.append(bool(body.noiseReduction))
        noise_changed = True
    if body.unlockExpression is not None:
        unlock_value = re.sub(r"\s+", "", body.unlockExpression.strip())[:64]
        if not unlock_value:
            raise HTTPException(status_code=400, detail="عبارت قفل خالی است")
        if not re.fullmatch(r"[0-9+\-*/.]+", unlock_value):
            raise HTTPException(
                status_code=400,
                detail="عبارت قفل فقط رقم و + - * / باشد",
            )
        fields.append("unlock_expression = %s")
        values.append(unlock_value)
        unlock_changed = True

    if not fields:
        raise HTTPException(status_code=400, detail="تغییری نیست")

    fields.append("updated_at = NOW()")
    values.append(publisher_id)

    row = await db.fetch_one(
        f"""
        UPDATE publishers SET {", ".join(fields)}
        WHERE id = %s
        RETURNING {PUBLISHER_COLUMNS}
        """,
        tuple(values),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if body.enabled is False:
        await set_desired_mode(publisher_id, "idle", push=True)
        refreshed = await db.fetch_one(
            f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
            (publisher_id,),
        )
        if refreshed:
            row = refreshed
    if noise_changed:
        await hub.push_noise_filter(publisher_id, noise_filter_level_from_row(row))
    if unlock_changed:
        await hub.push_unlock_expression(
            publisher_id, (row.get("unlock_expression") or "").strip()
        )
    changed = []
    if body.label is not None:
        changed.append("label")
    if body.enabled is not None:
        changed.append("enabled")
    if noise_changed:
        changed.append("noise")
    if unlock_changed:
        changed.append("unlock")
    name = (row.get("label") or row.get("username") or publisher_id)
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.update",
        message=f"ویرایش ناشر «{name}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={
            "changed": changed,
            "enabled": row.get("enabled"),
            "label": row.get("label"),
        },
    )
    return {"publisher": public_publisher(row)}


@router.put("/api/publishers/{publisher_id}/inputs")
async def put_publisher_inputs(
    publisher_id: str,
    body: SetInputsBody,
    admin: dict = Depends(require_admin),
):
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    try:
        payload = []
        for item in body.inputs:
            entry = item.model_dump()
            # Treat omitted desiredMode as "keep previous" via None
            if "desiredMode" not in item.model_fields_set:
                entry["desiredMode"] = None
            payload.append(entry)
        selected = validate_selected_inputs(
            [
                {
                    **entry,
                    "desiredMode": entry["desiredMode"]
                    if entry.get("desiredMode") is not None
                    else "idle",
                }
                for entry in payload
            ]
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err

    prev_by_device = {
        item["deviceId"]: item
        for item in parse_selected_inputs(existing.get("selected_inputs"))
    }
    for item, raw, body_item in zip(selected, payload, body.inputs):
        prev = prev_by_device.get(item["deviceId"])
        if raw.get("desiredMode") is None and prev is not None:
            item["desiredMode"] = prev["desiredMode"]
        if "gain" not in body_item.model_fields_set and prev is not None:
            item["gain"] = prev["gain"]
        if "volume" not in body_item.model_fields_set and prev is not None:
            item["volume"] = prev["volume"]

    row = await set_selected_inputs(publisher_id, selected, push=True)
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.inputs",
        message=f"تغییر ورودی‌های ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"slots": [item.get("slot") for item in selected]},
    )
    return {
        "publisher": public_publisher(row, include_detail=True),
    }


@router.post("/api/publishers/{publisher_id}/inputs/{slot}/listen-levels")
async def set_input_listen_levels(
    publisher_id: str,
    slot: int,
    body: ListenLevelsBody,
    _admin: dict = Depends(require_admin),
):
    """Persist admin listen gain/volume for one slot. Does not push to the phone."""
    if slot < 0 or slot >= MAX_INPUTS:
        raise HTTPException(status_code=400, detail="اسلات نامعتبر است")
    if body.gain is None and body.volume is None:
        raise HTTPException(status_code=400, detail="gain یا volume لازم است")

    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    selected = parse_selected_inputs(existing.get("selected_inputs"))
    found = False
    for item in selected:
        if item["slot"] != slot:
            continue
        if body.gain is not None:
            item["gain"] = clamp_gain(body.gain)
        if body.volume is not None:
            item["volume"] = clamp_volume(body.volume)
        found = True
        break
    if not found:
        raise HTTPException(status_code=404, detail="ورودی انتخاب‌شده پیدا نشد")

    row = await db.fetch_one(
        f"""
        UPDATE publishers
        SET selected_inputs = %s::jsonb,
            updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_COLUMNS}
        """,
        (selected_inputs_json(selected), publisher_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    return {"publisher": public_publisher(row, include_detail=True)}


@router.post("/api/publishers/{publisher_id}/inputs/{slot}/desired-mode")
async def set_input_desired_mode(
    publisher_id: str,
    slot: int,
    body: DesiredModeBody,
    admin: dict = Depends(require_admin),
):
    if slot < 0 or slot >= MAX_INPUTS:
        raise HTTPException(status_code=400, detail="اسلات نامعتبر است")
    mode = normalize_mode(body.mode)
    if mode is None:
        raise HTTPException(
            status_code=400,
            detail="حالت نامعتبر است — idle، streaming، recording یا both",
        )
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if mode != "idle" and not existing["enabled"]:
        raise HTTPException(status_code=403, detail="ناشر غیرفعال است")
    row = await set_slot_desired_mode(publisher_id, slot, mode, push=True)
    if not row:
        raise HTTPException(status_code=404, detail="ورودی انتخاب‌شده پیدا نشد")
    action, verb = mode_action_label(mode)
    await audit_admin(
        admin,
        category="stream",
        action=action,
        message=f"{verb} اسلات {slot} ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"slot": slot, "mode": mode},
    )
    return {"publisher": public_publisher(row, include_detail=True)}


@router.post("/api/publishers/{publisher_id}/desired-mode")
async def set_publisher_desired_mode(
    publisher_id: str,
    body: DesiredModeBody,
    admin: dict = Depends(require_admin),
):
    mode = normalize_mode(body.mode)
    if mode is None:
        raise HTTPException(
            status_code=400,
            detail="حالت نامعتبر است — idle، streaming، recording یا both",
        )
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if mode != "idle" and not existing["enabled"]:
        raise HTTPException(status_code=403, detail="ناشر غیرفعال است")
    row = await set_desired_mode(publisher_id, mode, push=True)
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    action, verb = mode_action_label(mode)
    await audit_admin(
        admin,
        category="stream",
        action=action,
        message=f"{verb} ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"mode": mode},
    )
    return {"publisher": public_publisher(row, include_detail=True)}


@router.post("/api/publishers/{publisher_id}/video")
async def set_publisher_video(
    publisher_id: str,
    body: SetVideoBody,
    admin: dict = Depends(require_admin),
):
    if body.facing is not None and str(body.facing).strip().lower() not in {
        "back",
        "front",
    }:
        raise HTTPException(
            status_code=400,
            detail="دوربین نامعتبر است — back یا front",
        )
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if body.enabled and not existing["enabled"]:
        raise HTTPException(status_code=403, detail="ناشر غیرفعال است")
    row = await set_desired_video(
        publisher_id,
        bool(body.enabled),
        body.facing,
        push=True,
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    enabled = bool(body.enabled)
    await audit_admin(
        admin,
        category="stream",
        action="stream.video_start" if enabled else "stream.video_stop",
        message=(
            f"شروع ویدیو ناشر «{row.get('username')}»"
            if enabled
            else f"توقف ویدیو ناشر «{row.get('username')}»"
        ),
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"enabled": enabled, "facing": row.get("video_facing")},
    )
    return {"publisher": public_publisher(row, include_detail=True)}


@router.post("/api/publishers/{publisher_id}/rotate-secret")
async def rotate_secret(publisher_id: str, admin: dict = Depends(require_admin)):
    secret = generate_secret(32)
    secret_hash = hash_password(secret)
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    # Keep channel selection across re-pair; only force idle modes
    preserved = parse_selected_inputs(existing.get("selected_inputs"))
    for item in preserved:
        item["desiredMode"] = "idle"

    row = await db.fetch_one(
        f"""
        UPDATE publishers SET secret_hash = %s, updated_at = NOW(),
          desired_mode = 'idle',
          selected_inputs = %s::jsonb,
          desired_video = FALSE,
          actual_video = FALSE,
          video_last_error = NULL,
          device_connected = FALSE
        WHERE id = %s
        RETURNING {PUBLISHER_COLUMNS}
        """,
        (
            secret_hash,
            json.dumps(preserved, ensure_ascii=False),
            publisher_id,
        ),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    # Drop live telemetry/actual; available_inputs stay in DB for the panel
    device_state.clear(publisher_id)
    await hub.push_desired(publisher_id, "idle")
    await hub.push_desired_inputs(publisher_id, preserved)
    await hub.push_desired_video(publisher_id, False, normalize_video_facing(row.get("video_facing")))
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.rotate_secret",
        message=f"تعویض رمز ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
    )
    return {"publisher": public_publisher(row, secret, include_detail=True)}


@router.put("/api/publishers/{publisher_id}/recording-schedule")
async def put_recording_schedule(
    publisher_id: str,
    body: RecordingScheduleBody,
    admin: dict = Depends(require_admin),
):
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    try:
        schedule = validate_recording_schedule(body.model_dump())
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err

    upload = parse_upload_schedule(existing.get("upload_schedule"))
    row = await db.fetch_one(
        f"""
        UPDATE publishers
        SET recording_schedule = %s::jsonb, updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_COLUMNS}
        """,
        (schedules_json(schedule), publisher_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    await hub.push_schedules(publisher_id, schedule, upload)
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.recording_schedule",
        message=f"به‌روزرسانی زمان‌بندی ضبط ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"enabled": schedule.get("enabled") if isinstance(schedule, dict) else None},
    )
    return {"publisher": public_publisher(row, include_detail=True)}


@router.put("/api/publishers/{publisher_id}/upload-schedule")
async def put_upload_schedule(
    publisher_id: str,
    body: UploadScheduleBody,
    admin: dict = Depends(require_admin),
):
    existing = await db.fetch_one(
        f"SELECT {PUBLISHER_COLUMNS} FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    try:
        schedule = validate_upload_schedule(body.model_dump())
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err

    recording = parse_recording_schedule(existing.get("recording_schedule"))
    row = await db.fetch_one(
        f"""
        UPDATE publishers
        SET upload_schedule = %s::jsonb, updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_COLUMNS}
        """,
        (schedules_json(schedule), publisher_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    await hub.push_schedules(publisher_id, recording, schedule)
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.upload_schedule",
        message=f"به‌روزرسانی زمان‌بندی آپلود ناشر «{row.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(row.get("username") or ""),
        details={"enabled": schedule.get("enabled") if isinstance(schedule, dict) else None},
    )
    return {"publisher": public_publisher(row, include_detail=True)}


def _logical_recording_name(name: str) -> str:
    raw = str(name or "").strip()
    if raw.lower().endswith(".sae"):
        return raw[:-4]
    return raw


def _merge_publisher_files(
    server_rows: list[dict[str, Any]],
    phone_entry: dict[str, Any],
) -> list[dict[str, Any]]:
    """Merge server DB rows with live phone inventory by logical .m4a name."""
    by_logical: dict[str, dict[str, Any]] = {}

    for r in server_rows:
        logical = _logical_recording_name(r["filename"])
        by_logical[logical] = {
            "id": str(r["id"]),
            "filename": logical,
            "sizeBytes": int(r["size_bytes"] or 0),
            "sha256": r.get("sha256"),
            "startedAt": r.get("started_at"),
            "endedAt": r.get("ended_at"),
            "uploadedAt": r.get("uploaded_at"),
            "encrypted": bool(r.get("encrypted")),
            "location": "server",
            "onServer": True,
            "onPhone": False,
            "phoneFilename": None,
            "phoneSynced": None,
            "inProgress": False,
        }

    for item in phone_entry.get("files") or []:
        stored = str(item.get("filename") or "")
        logical = _logical_recording_name(stored)
        in_progress = bool(item.get("inProgress"))
        phone_started, phone_ended = parse_segment_times(logical)
        existing = by_logical.get(logical)
        if existing is None:
            by_logical[logical] = {
                "id": None,
                "filename": logical,
                "sizeBytes": int(item.get("sizeBytes") or 0),
                "sha256": None,
                "startedAt": phone_started,
                "endedAt": phone_ended,
                "uploadedAt": None,
                "encrypted": bool(item.get("sealed")),
                "location": "phone",
                "onServer": False,
                "onPhone": True,
                "phoneFilename": stored,
                "phoneSynced": bool(item.get("synced")),
                "inProgress": in_progress,
            }
        else:
            existing["onPhone"] = True
            existing["location"] = "both"
            existing["phoneFilename"] = stored
            existing["phoneSynced"] = bool(item.get("synced"))
            existing["inProgress"] = in_progress or bool(existing.get("inProgress"))
            if not existing.get("encrypted"):
                existing["encrypted"] = bool(item.get("sealed"))
            if not existing.get("startedAt") and phone_started is not None:
                existing["startedAt"] = phone_started
                existing["endedAt"] = phone_ended

    files = list(by_logical.values())
    files.sort(
        key=lambda f: (
            str(f.get("startedAt") or f.get("uploadedAt") or ""),
            str(f.get("filename") or ""),
        ),
        reverse=True,
    )
    return files


class FetchPhoneFilesBody(BaseModel):
    filenames: list[str] = Field(default_factory=list, max_length=100)


class DeleteFilesBody(BaseModel):
    fileIds: list[str] = Field(default_factory=list, max_length=500)


@router.get("/api/publishers/{publisher_id}/files")
async def list_publisher_files(
    publisher_id: str, _admin: dict = Depends(require_admin)
):
    existing = await db.fetch_one(
        """
        SELECT id, device_connected
        FROM publishers
        WHERE id = %s
        """,
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    rows = await db.fetch_all(
        """
        SELECT id, filename, size_bytes, sha256, started_at, ended_at, uploaded_at, encrypted
        FROM recording_files
        WHERE publisher_id = %s
        ORDER BY COALESCE(started_at, uploaded_at) DESC, filename DESC
        """,
        (publisher_id,),
    )
    # Live hub membership is the source of truth (DB flag can lag during upload).
    connected = hub.is_connected(publisher_id)
    if connected and not existing.get("device_connected"):
        # Heal stale DB flag so the rest of the admin UI stays green.
        await db.execute(
            """
            UPDATE publishers
            SET device_connected = TRUE, device_last_seen_at = NOW()
            WHERE id = %s
            """,
            (publisher_id,),
        )
    # Keep last phone inventory even if briefly disconnected — clearing it made
    # sync appear to fail and forced useless re-fetches.
    phone_entry = device_state.get_phone_files(publisher_id)
    if connected and not phone_entry.get("files") and phone_entry.get("reportedAt") is None:
        await hub.push_request_phone_files(publisher_id)
    return {
        "files": _merge_publisher_files(rows, phone_entry),
        "deviceConnected": connected,
        "phoneReportedAt": phone_entry.get("reportedAt"),
    }


@router.post("/api/publishers/{publisher_id}/files/sync")
async def sync_publisher_files(
    publisher_id: str, admin: dict = Depends(require_admin)
):
    existing = await db.fetch_one(
        "SELECT id, username FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if not hub.is_connected(publisher_id):
        raise HTTPException(status_code=409, detail="دستگاه آنلاین نیست")
    ok = await hub.push_sync_now(publisher_id)
    if not ok:
        raise HTTPException(status_code=409, detail="ارسال دستور همگام‌سازی ممکن نشد")
    await hub.push_request_phone_files(publisher_id)
    await audit_admin(
        admin,
        category="file",
        action="file.sync",
        message=f"همگام‌سازی فایل‌های ناشر «{existing.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(existing.get("username") or ""),
    )
    return {"ok": True, "accepted": True}


@router.post("/api/publishers/{publisher_id}/files/fetch")
async def fetch_publisher_files(
    publisher_id: str,
    body: FetchPhoneFilesBody,
    admin: dict = Depends(require_admin),
):
    existing = await db.fetch_one(
        "SELECT id, username FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if not hub.is_connected(publisher_id):
        raise HTTPException(status_code=409, detail="دستگاه آنلاین نیست")
    names: list[str] = []
    for raw in body.filenames:
        name = str(raw or "").strip()
        if not name or ".." in name or "/" in name or "\\" in name:
            continue
        lower = name.lower()
        # Accept .m4a / .m4a.sae, or bare logical names (append .m4a).
        if lower.endswith(".m4a.sae"):
            pass
        elif lower.endswith(".m4a"):
            pass
        elif "." not in name:
            name = f"{name}.m4a"
            lower = name.lower()
        else:
            continue
        names.append(name[:240])
        # Also ask for sealed sibling so phone can match either form.
        if lower.endswith(".m4a") and not lower.endswith(".m4a.sae"):
            names.append(f"{name}.sae")
        elif lower.endswith(".m4a.sae"):
            names.append(name[: -len(".sae")])
    # Dedupe preserving order
    seen: set[str] = set()
    unique: list[str] = []
    for name in names:
        if name in seen:
            continue
        seen.add(name)
        unique.append(name)
    if not unique:
        raise HTTPException(status_code=400, detail="نام فایل نامعتبر است")
    ok = await hub.push_upload_files(publisher_id, unique)
    if not ok:
        raise HTTPException(status_code=409, detail="ارسال دستور دریافت فایل ممکن نشد")
    await audit_admin(
        admin,
        category="file",
        action="file.fetch",
        message=f"درخواست دریافت {len(unique)} فایل از گوشی «{existing.get('username')}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(existing.get("username") or ""),
        details={"count": len(unique)},
    )
    return {"ok": True, "accepted": True, "filenames": unique}


@router.get("/api/files")
async def list_recording_library(_admin: dict = Depends(require_admin)):
    rows = await db.fetch_all(
        """
        SELECT p.id, p.username, p.label,
               COUNT(f.id) AS file_count,
               COALESCE(SUM(f.size_bytes), 0) AS total_bytes
        FROM publishers p
        LEFT JOIN recording_files f ON f.publisher_id = p.id
        GROUP BY p.id, p.username, p.label
        ORDER BY LOWER(COALESCE(NULLIF(p.label, ''), p.username))
        """
    )
    return {
        "publishers": [
            {
                "id": str(r["id"]),
                "username": r["username"],
                "label": r["label"] or "",
                "fileCount": int(r["file_count"] or 0),
                "totalBytes": int(r["total_bytes"] or 0),
            }
            for r in rows
        ]
    }


def _unlink_quiet(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


@router.get("/api/publishers/{publisher_id}/files/{file_id}/download")
async def download_publisher_file(
    publisher_id: str,
    file_id: str,
    play: bool = Query(default=False),
    admin: dict = Depends(require_admin),
):
    row = await db.fetch_one(
        """
        SELECT f.id, f.filename, f.rel_path, f.encrypted, p.recording_private_key, p.username
        FROM recording_files f
        JOIN publishers p ON p.id = f.publisher_id
        WHERE f.id = %s AND f.publisher_id = %s
        """,
        (file_id, publisher_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد")
    try:
        path = absolute_path(row["rel_path"])
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err)) from err
    if not path.is_file():
        raise HTTPException(status_code=404, detail="فایل روی دیسک نیست")

    await audit_admin(
        admin,
        category="file",
        action="file.play" if play else "file.download",
        message=(
            f"پخش فایل «{row['filename']}»"
            if play
            else f"دانلود فایل «{row['filename']}»"
        ),
        resource_type="file",
        resource_id=str(row["id"]),
        resource_name=str(row["filename"]),
        details={"publisherId": publisher_id, "publisher": row.get("username"), "play": play},
    )

    disposition = "inline" if play else "attachment"
    download_name = row["filename"]
    if not str(download_name).lower().endswith(".m4a"):
        download_name = f"{download_name}.m4a"

    if not row.get("encrypted"):
        return FileResponse(
            path,
            media_type="audio/mp4",
            filename=download_name,
            content_disposition_type=disposition,
        )

    private = row.get("recording_private_key")
    if not private:
        raise HTTPException(status_code=500, detail="کلید رمزگشایی این دستگاه موجود نیست")
    try:
        plain = open_sae(str(private), path.read_bytes())
    except ValueError as err:
        raise HTTPException(status_code=500, detail="رمزگشایی فایل ممکن نشد") from err

    fd, tmp_name = tempfile.mkstemp(prefix="sa-play-", suffix=".m4a")
    try:
        os.write(fd, plain)
    finally:
        os.close(fd)
    return FileResponse(
        Path(tmp_name),
        media_type="audio/mp4",
        filename=download_name,
        content_disposition_type=disposition,
        background=BackgroundTask(_unlink_quiet, tmp_name),
    )


@router.delete("/api/publishers/{publisher_id}/files/{file_id}")
async def delete_publisher_file(
    publisher_id: str,
    file_id: str,
    admin: dict = Depends(require_admin),
):
    row = await db.fetch_one(
        """
        SELECT id, rel_path, filename
        FROM recording_files
        WHERE id = %s AND publisher_id = %s
        """,
        (file_id, publisher_id),
    )
    if not row:
        raise HTTPException(status_code=404, detail="فایل پیدا نشد")
    await db.execute(
        "DELETE FROM recording_files WHERE id = %s",
        (file_id,),
    )
    delete_file(row["rel_path"])
    await audit_admin(
        admin,
        category="file",
        action="file.delete",
        message=f"حذف فایل «{row.get('filename')}»",
        resource_type="file",
        resource_id=str(row["id"]),
        resource_name=str(row.get("filename") or ""),
        details={"publisherId": publisher_id},
    )
    return {"ok": True, "deleted": 1}


@router.post("/api/publishers/{publisher_id}/files/delete")
async def delete_publisher_files_bulk(
    publisher_id: str,
    body: DeleteFilesBody,
    admin: dict = Depends(require_admin),
):
    """Delete many server recordings in one round-trip (DB + disk)."""
    existing = await db.fetch_one(
        "SELECT id FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not existing:
        raise HTTPException(status_code=404, detail="پیدا نشد")

    ids: list[str] = []
    seen: set[str] = set()
    for raw in body.fileIds:
        file_id = str(raw or "").strip()
        if not file_id or file_id in seen:
            continue
        seen.add(file_id)
        ids.append(file_id)
        if len(ids) >= 500:
            break
    if not ids:
        raise HTTPException(status_code=400, detail="هیچ فایلی انتخاب نشده")

    placeholders = ", ".join(["%s"] * len(ids))
    rows = await db.fetch_all(
        f"""
        SELECT id, rel_path
        FROM recording_files
        WHERE publisher_id = %s AND id IN ({placeholders})
        """,
        (publisher_id, *ids),
    )
    if not rows:
        return {"ok": True, "deleted": 0}

    deleted_ids = [str(r["id"]) for r in rows]
    rel_paths = [str(r["rel_path"]) for r in rows if r.get("rel_path")]
    del_placeholders = ", ".join(["%s"] * len(deleted_ids))

    await db.execute(
        f"""
        DELETE FROM recording_files
        WHERE publisher_id = %s AND id IN ({del_placeholders})
        """,
        (publisher_id, *deleted_ids),
    )
    # Unlink on disk after DB commit — keep API response fast.
    delete_files(rel_paths)
    await audit_admin(
        admin,
        category="file",
        action="file.delete_bulk",
        message=f"حذف گروهی {len(deleted_ids)} فایل",
        resource_type="publisher",
        resource_id=publisher_id,
        details={"deleted": len(deleted_ids)},
    )
    return {"ok": True, "deleted": len(deleted_ids)}


@router.delete("/api/publishers/{publisher_id}")
async def delete_publisher(publisher_id: str, admin: dict = Depends(require_admin)):
    existing = await db.fetch_one(
        "SELECT id, username, label FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    count = await db.execute("DELETE FROM publishers WHERE id = %s", (publisher_id,))
    if count == 0:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    device_state.clear(publisher_id)
    remove_publisher_files(publisher_id)
    name = (existing or {}).get("username") or publisher_id
    await audit_admin(
        admin,
        category="publisher",
        action="publisher.delete",
        message=f"حذف ناشر «{name}»",
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(name),
    )
    return {"ok": True}


@router.post("/api/streams/{publisher_id}/listen-token")
async def listen_token(
    publisher_id: str,
    admin: dict = Depends(require_admin),
    body: ListenTokenBody = ListenTokenBody(),
):
    settings = get_settings()
    pub = await db.fetch_one(
        "SELECT id, stream_path, enabled, selected_inputs FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not pub:
        raise HTTPException(status_code=404, detail="پیدا نشد")
    if not pub["enabled"]:
        raise HTTPException(status_code=403, detail="ناشر غیرفعال است")

    kind = str(body.kind or "audio").strip().lower()
    if kind not in {"audio", "video"}:
        raise HTTPException(status_code=400, detail="نوع گوش دادن نامعتبر است")

    slot = body.slot
    if kind == "video":
        stream_path = video_stream_path(pub["stream_path"])
        slot = None
    elif slot is not None:
        if slot < 0 or slot >= MAX_INPUTS:
            raise HTTPException(status_code=400, detail="اسلات نامعتبر است")
        selected = parse_selected_inputs(pub.get("selected_inputs"))
        if not any(item["slot"] == slot for item in selected):
            raise HTTPException(status_code=404, detail="اسلات در ورودی‌های انتخاب‌شده نیست")
        stream_path = slot_stream_path(pub["stream_path"], slot)
    else:
        # Prefer first selected slot if present; else legacy base path
        selected = parse_selected_inputs(pub.get("selected_inputs"))
        if selected:
            stream_path = slot_stream_path(pub["stream_path"], selected[0]["slot"])
            slot = selected[0]["slot"]
        else:
            stream_path = pub["stream_path"]

    token = sign_listen_token(
        publisher_id=str(pub["id"]),
        stream_path=stream_path,
        admin_id=str(admin.get("sub")),
    )
    await audit_admin(
        admin,
        category="stream",
        action="stream.listen_token",
        message=f"صدور مجوز گوش دادن برای ناشر {publisher_id}",
        resource_type="publisher",
        resource_id=publisher_id,
        details={"kind": kind, "slot": slot, "streamPath": stream_path},
    )
    return {
        "token": token,
        "expiresIn": settings.listen_token_ttl_seconds,
        "slot": slot,
        "kind": kind,
        "streamPath": stream_path,
        "whepUrl": f"https://{settings.domain}/{stream_path}/whep",
        "authorization": f"Bearer __listen__:{token}",
    }
