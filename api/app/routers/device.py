"""Phone device WebSocket control channel + file sync HTTP APIs."""

from __future__ import annotations

import json
import logging
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Header, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect

from app import db
from app.audit import mode_action_label, write_audit
from app.control_hub import hub
from app.request_context import current_ws_meta, meta_from_request, meta_from_websocket
from app.control_modes import merge_mode, mode_to_flags, normalize_mode
from app.device_state import device_state
from app.password import verify_password
from app.publisher_inputs import (
    desired_inputs_wire,
    normalize_video_facing,
    parse_selected_inputs,
    rollup_mode,
    selected_inputs_json,
)
from app.recording_crypto import generate_private_b64, public_b64_from_private
from app.recordings_store import (
    delete_file,
    extract_zip_m4a,
    manifest_filename,
    store_recording_bytes,
)
from app.schedules import parse_recording_schedule, parse_upload_schedule

router = APIRouter(tags=["device"])
logger = logging.getLogger(__name__)

PUBLISHER_SELECT = """
    SELECT id, username, label, secret_hash, stream_path, enabled,
           desired_mode, actual_mode, device_connected,
           device_last_seen_at, device_last_error, selected_inputs,
           available_inputs, noise_reduction, noise_filter_level,
           recording_schedule, upload_schedule,
           desired_video, actual_video, video_facing, video_last_error,
           created_at, updated_at
    FROM publishers
"""

PUBLISHER_RETURNING = """
    id, username, label, stream_path, enabled,
    desired_mode, actual_mode, device_connected,
    device_last_seen_at, device_last_error, selected_inputs,
    available_inputs, noise_reduction, noise_filter_level,
    recording_schedule, upload_schedule,
    desired_video, actual_video, video_facing, video_last_error,
    created_at, updated_at
"""


def _parse_bearer(header: str | None) -> tuple[str, str] | None:
    if not header:
        return None
    raw = header.strip()
    if raw.lower().startswith("bearer "):
        raw = raw[7:].strip()
    if ":" not in raw:
        return None
    user, secret = raw.split(":", 1)
    user = user.strip()
    secret = secret.strip()
    if not user or not secret:
        return None
    return user, secret


async def authenticate_publisher_http(
    authorization: str | None,
    *,
    request: Request | None = None,
    log_failure: bool = False,
) -> dict[str, Any]:
    creds = _parse_bearer(authorization)
    meta = meta_from_request(request) if request is not None else None
    if creds is None:
        if log_failure:
            await write_audit(
                category="device",
                action="device.auth.failure",
                outcome="denied",
                actor_type="anonymous",
                message="احراز هویت دستگاه ناموفق: اعتبارنامه ارسال نشد",
                details={"reason": "missing_credentials", "channel": "http"},
                meta=meta,
            )
        raise HTTPException(status_code=401, detail="احراز هویت لازم است")
    username, secret = creds
    pub = await db.fetch_one(
        PUBLISHER_SELECT + " WHERE username = %s",
        (username,),
    )
    if not pub or not pub["enabled"]:
        if log_failure:
            await write_audit(
                category="device",
                action="device.auth.failure",
                outcome="denied",
                actor_type="publisher",
                actor_name=username,
                message=f"ورود دستگاه «{username}» رد شد",
                details={"reason": "disabled_or_unknown", "channel": "http"},
                meta=meta,
            )
        raise HTTPException(status_code=403, detail="دسترسی رد شد")
    if not verify_password(pub["secret_hash"], secret):
        if log_failure:
            await write_audit(
                category="device",
                action="device.auth.failure",
                outcome="failure",
                actor_type="publisher",
                actor_id=str(pub["id"]),
                actor_name=username,
                message=f"ورود دستگاه «{username}» ناموفق بود",
                details={"reason": "bad_secret", "channel": "http"},
                meta=meta,
            )
        raise HTTPException(status_code=403, detail="دسترسی رد شد")
    return pub


async def _authenticate_publisher(ws: WebSocket) -> dict[str, Any] | None:
    meta = meta_from_websocket(ws)
    creds = _parse_bearer(ws.headers.get("authorization"))
    if creds is None:
        token = ws.query_params.get("token") or ""
        if ":" in token:
            user, secret = token.split(":", 1)
            creds = (user.strip(), secret.strip()) if user.strip() and secret.strip() else None
    if creds is None:
        await write_audit(
            category="device",
            action="device.auth.failure",
            outcome="denied",
            actor_type="anonymous",
            message="اتصال دستگاه رد شد: اعتبارنامه ارسال نشد",
            details={"reason": "missing_credentials", "channel": "ws"},
            meta=meta,
        )
        await ws.close(code=4401)
        return None

    username, secret = creds
    pub = await db.fetch_one(
        PUBLISHER_SELECT + " WHERE username = %s",
        (username,),
    )
    if not pub or not pub["enabled"]:
        await write_audit(
            category="device",
            action="device.auth.failure",
            outcome="denied",
            actor_type="publisher",
            actor_name=username,
            message=f"اتصال دستگاه «{username}» رد شد",
            details={"reason": "disabled_or_unknown", "channel": "ws"},
            meta=meta,
        )
        await ws.close(code=4403)
        return None
    if not verify_password(pub["secret_hash"], secret):
        await write_audit(
            category="device",
            action="device.auth.failure",
            outcome="failure",
            actor_type="publisher",
            actor_id=str(pub["id"]),
            actor_name=username,
            message=f"اتصال دستگاه «{username}» ناموفق بود",
            details={"reason": "bad_secret", "channel": "ws"},
            meta=meta,
        )
        await ws.close(code=4403)
        return None
    return pub


def _schedules_payload(row: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "recordingSchedule": parse_recording_schedule(
            row.get("recording_schedule") if row else None
        ),
        "uploadSchedule": parse_upload_schedule(
            row.get("upload_schedule") if row else None
        ),
    }


async def _send_desired_bundle(ws: WebSocket, publisher_id: str) -> None:
    row = await db.fetch_one(
        """
        SELECT desired_mode, selected_inputs, noise_reduction, noise_filter_level,
               recording_schedule, upload_schedule, unlock_expression,
               desired_video, video_facing
        FROM publishers WHERE id = %s
        """,
        (publisher_id,),
    )
    mode = normalize_mode(row["desired_mode"] if row else None) or "idle"
    selected = parse_selected_inputs(row.get("selected_inputs") if row else None)
    if row and row.get("noise_filter_level") is not None:
        try:
            noise_filter_level = max(0, min(100, int(row.get("noise_filter_level"))))
        except (TypeError, ValueError):
            noise_filter_level = 70
    else:
        noise_filter_level = 70 if (bool(row.get("noise_reduction", True)) if row else True) else 0
    unlock_expression = (row.get("unlock_expression") or "").strip() if row else ""
    schedules = _schedules_payload(row)
    desired_video = bool(row.get("desired_video")) if row else False
    video_facing = normalize_video_facing(row.get("video_facing") if row else None)
    await ws.send_text(
        json.dumps(
            {
                "type": "desired",
                "mode": mode,
                "publisherId": publisher_id,
            },
            ensure_ascii=False,
        )
    )
    await ws.send_text(
        json.dumps(
            {
                "type": "desired_inputs",
                "inputs": desired_inputs_wire(selected),
            },
            ensure_ascii=False,
        )
    )
    await ws.send_text(
        json.dumps(
            {
                "type": "desired_video",
                "enabled": desired_video,
                "facing": video_facing,
            },
            ensure_ascii=False,
        )
    )
    await ws.send_text(
        json.dumps(
            {
                "type": "noise_filter",
                "level": noise_filter_level,
                "enabled": noise_filter_level > 0,
            },
            ensure_ascii=False,
        )
    )
    await ws.send_text(
        json.dumps(
            {
                "type": "schedules",
                **schedules,
            },
            ensure_ascii=False,
        )
    )
    public_key = await ensure_recording_public_key(publisher_id)
    await ws.send_text(
        json.dumps(
            {"type": "recording_key", "publicKey": public_key},
            ensure_ascii=False,
        )
    )
    if unlock_expression:
        await ws.send_text(
            json.dumps(
                {"type": "unlock_expression", "expression": unlock_expression},
                ensure_ascii=False,
            )
        )


async def ensure_recording_public_key(publisher_id: str) -> str:
    row = await db.fetch_one(
        "SELECT recording_private_key FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    private = (row or {}).get("recording_private_key") if row else None
    if not private:
        private = generate_private_b64()
        await db.execute(
            """
            UPDATE publishers
            SET recording_private_key = %s
            WHERE id = %s
              AND (recording_private_key IS NULL OR recording_private_key = '')
            """,
            (private, publisher_id),
        )
        row = await db.fetch_one(
            "SELECT recording_private_key FROM publishers WHERE id = %s",
            (publisher_id,),
        )
        private = (row or {}).get("recording_private_key") or private
    return public_b64_from_private(str(private))


@router.websocket("/api/device/ws")
async def device_ws(ws: WebSocket) -> None:
    await ws.accept()
    pub = await _authenticate_publisher(ws)
    if pub is None:
        return

    publisher_id = str(pub["id"])
    ws_meta = meta_from_websocket(ws)
    ws_token = current_ws_meta.set(ws_meta)
    replaced = hub.is_connected(publisher_id)
    await hub.connect(publisher_id, ws)
    await write_audit(
        category="device",
        action="device.connect",
        outcome="success",
        actor_type="publisher",
        actor_id=publisher_id,
        actor_name=str(pub.get("username") or ""),
        resource_type="publisher",
        resource_id=publisher_id,
        resource_name=str(pub.get("username") or ""),
        message=f"دستگاه «{pub.get('username')}» متصل شد ({ws_meta.get('device_label')})",
        details={"replacedPrevious": replaced},
        meta=ws_meta,
    )
    if replaced:
        await write_audit(
            category="device",
            action="device.replaced",
            outcome="success",
            actor_type="publisher",
            actor_id=publisher_id,
            actor_name=str(pub.get("username") or ""),
            resource_type="publisher",
            resource_id=publisher_id,
            resource_name=str(pub.get("username") or ""),
            message=f"اتصال قبلی دستگاه «{pub.get('username')}» قطع شد",
            details={"reason": "new_device_login"},
            meta=ws_meta,
        )
    await db.execute(
        """
        UPDATE publishers
        SET device_connected = TRUE,
            device_last_seen_at = NOW(),
            device_last_error = NULL
        WHERE id = %s
        """,
        (publisher_id,),
    )
    # Warm in-memory cache from DB so the admin panel has inputs immediately
    cached_available = pub.get("available_inputs")
    if isinstance(cached_available, list) and cached_available:
        device_state.set_available(publisher_id, cached_available)
    elif isinstance(cached_available, str):
        try:
            parsed = json.loads(cached_available)
            if isinstance(parsed, list) and parsed:
                device_state.set_available(publisher_id, parsed)
        except json.JSONDecodeError:
            pass

    try:
        await _send_desired_bundle(ws, publisher_id)
        await ws.send_text(
            json.dumps({"type": "request_inventory"}, ensure_ascii=False)
        )

        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                await ws.send_text(
                    json.dumps({"type": "error", "error": "invalid_json"}, ensure_ascii=False)
                )
                continue
            await _handle_device_message(ws, publisher_id, msg)
    except WebSocketDisconnect:
        logger.info("Device disconnected publisher=%s", publisher_id)
    except Exception as err:  # noqa: BLE001
        logger.warning("Device WS error publisher=%s: %s", publisher_id, err)
    finally:
        await hub.disconnect(publisher_id, ws)
        still_connected = hub.is_connected(publisher_id)
        if not still_connected:
            # Keep phone file cache — reconnect often follows within seconds and
            # wiping inventory made admin sync throw "دستگاه قطع شد".
            await db.execute(
                """
                UPDATE publishers
                SET device_connected = FALSE,
                    device_last_seen_at = NOW()
                WHERE id = %s
                """,
                (publisher_id,),
            )
            await write_audit(
                category="device",
                action="device.disconnect",
                outcome="success",
                actor_type="publisher",
                actor_id=publisher_id,
                actor_name=str(pub.get("username") or ""),
                resource_type="publisher",
                resource_id=publisher_id,
                resource_name=str(pub.get("username") or ""),
                message=f"دستگاه «{pub.get('username')}» قطع شد",
                meta=ws_meta,
            )
        current_ws_meta.reset(ws_token)


async def _handle_device_message(
    ws: WebSocket, publisher_id: str, msg: dict[str, Any]
) -> None:
    msg_type = str(msg.get("type") or "").strip().lower()

    if msg_type == "ping":
        await db.execute(
            """
            UPDATE publishers
            SET device_last_seen_at = NOW(), device_connected = TRUE
            WHERE id = %s
            """,
            (publisher_id,),
        )
        await ws.send_text(json.dumps({"type": "pong"}, ensure_ascii=False))
        return

    if msg_type == "hello":
        await db.execute(
            """
            UPDATE publishers
            SET device_last_seen_at = NOW(), device_connected = TRUE
            WHERE id = %s
            """,
            (publisher_id,),
        )
        pub = await db.fetch_one(
            "SELECT username FROM publishers WHERE id = %s",
            (publisher_id,),
        )
        await write_audit(
            category="device",
            action="device.hello",
            outcome="success",
            actor_type="publisher",
            actor_id=publisher_id,
            actor_name=str((pub or {}).get("username") or ""),
            resource_type="publisher",
            resource_id=publisher_id,
            resource_name=str((pub or {}).get("username") or ""),
            message=f"ورود/معرفی دستگاه «{(pub or {}).get('username') or publisher_id}»",
        )
        await _send_desired_bundle(ws, publisher_id)
        await ws.send_text(
            json.dumps({"type": "request_inventory"}, ensure_ascii=False)
        )
        return

    if msg_type == "set_desired":
        mode = normalize_mode(str(msg.get("mode") or ""))
        if mode is None:
            await ws.send_text(
                json.dumps({"type": "error", "error": "invalid_mode"}, ensure_ascii=False)
            )
            return
        await set_desired_mode(publisher_id, mode, push=False)
        action, verb = mode_action_label(mode)
        pub = await db.fetch_one(
            "SELECT username FROM publishers WHERE id = %s",
            (publisher_id,),
        )
        await write_audit(
            category="stream",
            action=action,
            outcome="success",
            actor_type="publisher",
            actor_id=publisher_id,
            actor_name=str((pub or {}).get("username") or ""),
            resource_type="publisher",
            resource_id=publisher_id,
            resource_name=str((pub or {}).get("username") or ""),
            message=f"{verb} از دستگاه «{(pub or {}).get('username') or publisher_id}»",
            details={"mode": mode, "source": "device"},
        )
        await ws.send_text(
            json.dumps({"type": "desired", "mode": mode}, ensure_ascii=False)
        )
        return

    if msg_type == "set_slot_desired":
        mode = normalize_mode(str(msg.get("mode") or ""))
        try:
            slot = int(msg.get("slot"))
        except (TypeError, ValueError):
            slot = -1
        if mode is None or slot < 0:
            await ws.send_text(
                json.dumps(
                    {"type": "error", "error": "invalid_slot_mode"},
                    ensure_ascii=False,
                )
            )
            return
        # Push so admin UI refreshes; phone already applied locally.
        updated = await set_slot_desired_mode(publisher_id, slot, mode, push=True)
        if updated is None:
            await ws.send_text(
                json.dumps(
                    {"type": "error", "error": "unknown_slot"},
                    ensure_ascii=False,
                )
            )
            return
        action, verb = mode_action_label(mode)
        await write_audit(
            category="stream",
            action=action,
            outcome="success",
            actor_type="publisher",
            actor_id=publisher_id,
            actor_name=str(updated.get("username") or ""),
            resource_type="publisher",
            resource_id=publisher_id,
            resource_name=str(updated.get("username") or ""),
            message=f"{verb} اسلات {slot} از دستگاه «{updated.get('username')}»",
            details={"mode": mode, "slot": slot, "source": "device"},
        )
        return

    if msg_type == "actual":
        mode = normalize_mode(str(msg.get("mode") or ""))
        if mode is None:
            await ws.send_text(
                json.dumps({"type": "error", "error": "invalid_mode"}, ensure_ascii=False)
            )
            return
        error = msg.get("error")
        error_text = None
        if error is not None:
            error_text = str(error).strip()[:500] or None
        await db.execute(
            """
            UPDATE publishers
            SET actual_mode = %s,
                device_last_error = %s,
                device_last_seen_at = NOW(),
                device_connected = TRUE
            WHERE id = %s
            """,
            (mode, error_text, publisher_id),
        )
        return

    if msg_type == "available_inputs":
        devices = msg.get("devices")
        if not isinstance(devices, list):
            await ws.send_text(
                json.dumps({"type": "error", "error": "invalid_devices"}, ensure_ascii=False)
            )
            return
        device_state.set_available(publisher_id, devices)
        cleaned = device_state.get_available(publisher_id)
        await db.execute(
            """
            UPDATE publishers
            SET available_inputs = %s::jsonb,
                device_last_seen_at = NOW(),
                device_connected = TRUE
            WHERE id = %s
            """,
            (json.dumps(cleaned, ensure_ascii=False), publisher_id),
        )
        return

    if msg_type == "actual_inputs":
        inputs = msg.get("inputs")
        if not isinstance(inputs, list):
            await ws.send_text(
                json.dumps({"type": "error", "error": "invalid_inputs"}, ensure_ascii=False)
            )
            return
        device_state.set_actual(publisher_id, inputs)
        actual_list = device_state.get_actual(publisher_id)
        rolled = rollup_mode(
            [{"desiredMode": i.get("mode")} for i in actual_list],
            key="desiredMode",
        )
        errors = [i.get("error") for i in actual_list if i.get("error")]
        error_text = errors[0] if errors else None
        await db.execute(
            """
            UPDATE publishers
            SET actual_mode = %s,
                device_last_error = %s,
                device_last_seen_at = NOW(),
                device_connected = TRUE
            WHERE id = %s
            """,
            (rolled, error_text, publisher_id),
        )
        return

    if msg_type == "telemetry":
        device_state.add_telemetry(publisher_id, msg)
        await db.execute(
            """
            UPDATE publishers
            SET device_last_seen_at = NOW(), device_connected = TRUE
            WHERE id = %s
            """,
            (publisher_id,),
        )
        return

    if msg_type == "actual_video":
        enabled = bool(msg.get("enabled"))
        facing = normalize_video_facing(msg.get("facing"))
        error = msg.get("error")
        error_text = None
        if error is not None:
            error_text = str(error).strip()[:500] or None
        await db.execute(
            """
            UPDATE publishers
            SET actual_video = %s,
                video_facing = %s,
                video_last_error = %s,
                device_last_seen_at = NOW(),
                device_connected = TRUE
            WHERE id = %s
            """,
            (enabled, facing, error_text, publisher_id),
        )
        return

    if msg_type == "phone_files":
        files = msg.get("files")
        if not isinstance(files, list):
            await ws.send_text(
                json.dumps({"type": "error", "error": "invalid_files"}, ensure_ascii=False)
            )
            return
        device_state.set_phone_files(publisher_id, files)
        await db.execute(
            """
            UPDATE publishers
            SET device_last_seen_at = NOW(), device_connected = TRUE
            WHERE id = %s
            """,
            (publisher_id,),
        )
        return

    await ws.send_text(
        json.dumps({"type": "error", "error": "unknown_type"}, ensure_ascii=False)
    )


@router.get("/api/device/files/manifest")
async def device_files_manifest(
    request: Request,
    authorization: str | None = Header(default=None),
    sync_from: str | None = Query(default=None, alias="from"),
):
    pub = await authenticate_publisher_http(
        authorization, request=request, log_failure=True
    )
    publisher_id = str(pub["id"])
    upload = parse_upload_schedule(pub.get("upload_schedule"))
    from_date = sync_from or upload.get("syncFromDate")
    rows = await db.fetch_all(
        """
        SELECT filename, rel_path, size_bytes, sha256, uploaded_at, encrypted
        FROM recording_files
        WHERE publisher_id = %s
          AND (%s::date IS NULL OR COALESCE(started_at::date, uploaded_at::date) >= %s::date)
        ORDER BY filename
        """,
        (publisher_id, from_date, from_date),
    )
    return {
        "files": [
            {
                "filename": r["filename"],
                "storedName": manifest_filename(
                    r["filename"], r["rel_path"], bool(r.get("encrypted"))
                ),
                "sizeBytes": int(r["size_bytes"] or 0),
                "sha256": r.get("sha256"),
                "uploadedAt": r.get("uploaded_at"),
            }
            for r in rows
        ],
        "from": from_date,
    }


@router.post("/api/device/files/upload")
async def device_files_upload(
    request: Request,
    authorization: str | None = Header(default=None),
    file: UploadFile = File(...),
):
    pub = await authenticate_publisher_http(
        authorization, request=request, log_failure=True
    )
    publisher_id = str(pub["id"])
    original_name = Path(file.filename or "upload.bin").name
    lower = original_name.lower()
    is_zip = lower.endswith(".zip")
    is_recording = lower.endswith(".m4a.sae") or lower.endswith(".m4a")
    if not is_zip and not is_recording:
        raise HTTPException(
            status_code=400,
            detail="فقط ZIP یا فایل ضبط (.m4a / .m4a.sae) پذیرفته می‌شود",
        )

    suffix = ".zip" if is_zip else (".m4a.sae" if lower.endswith(".m4a.sae") else ".m4a")
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp_path = Path(tmp.name)
        while True:
            # Larger chunks cut syscall overhead on multi‑MB uploads.
            chunk = await file.read(4 * 1024 * 1024)
            if not chunk:
                break
            tmp.write(chunk)

    stored_meta: list[dict[str, Any]] = []
    try:
        try:
            if is_zip:
                stored_meta = extract_zip_m4a(publisher_id, tmp_path)
            else:
                data = tmp_path.read_bytes()
                stored_meta = [
                    store_recording_bytes(publisher_id, original_name, data)
                ]
        except zipfile.BadZipFile as err:
            raise HTTPException(status_code=400, detail="ZIP نامعتبر است") from err
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err

        if not stored_meta:
            raise HTTPException(
                status_code=400,
                detail="هیچ فایل ضبط معتبری در آپلود نبود",
            )

        saved: list[dict[str, Any]] = []
        for item in stored_meta:
            file_id = str(uuid.uuid4())
            previous = await db.fetch_one(
                """
                SELECT rel_path FROM recording_files
                WHERE publisher_id = %s AND filename = %s
                """,
                (publisher_id, item["filename"]),
            )
            row = await db.fetch_one(
                """
                INSERT INTO recording_files (
                  id, publisher_id, filename, rel_path, size_bytes, sha256,
                  started_at, ended_at, uploaded_at, encrypted
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW(), %s)
                ON CONFLICT (publisher_id, filename) DO UPDATE
                  SET rel_path = EXCLUDED.rel_path,
                      size_bytes = EXCLUDED.size_bytes,
                      sha256 = EXCLUDED.sha256,
                      started_at = EXCLUDED.started_at,
                      ended_at = EXCLUDED.ended_at,
                      uploaded_at = NOW(),
                      encrypted = EXCLUDED.encrypted
                RETURNING id, filename, rel_path, size_bytes, uploaded_at,
                          started_at, ended_at, encrypted
                """,
                (
                    file_id,
                    publisher_id,
                    item["filename"],
                    item["rel_path"],
                    item["size_bytes"],
                    item["sha256"],
                    item["started_at"],
                    item["ended_at"],
                    bool(item.get("encrypted")),
                ),
            )
            old_rel = previous.get("rel_path") if previous else None
            if old_rel and old_rel != item["rel_path"]:
                delete_file(old_rel)
            if row:
                stored_name = manifest_filename(
                    row["filename"],
                    row["rel_path"],
                    bool(row.get("encrypted")),
                )
                saved.append(
                    {
                        "id": str(row["id"]),
                        "filename": row["filename"],
                        "storedName": stored_name,
                        "sizeBytes": int(row["size_bytes"] or 0),
                        "uploadedAt": row.get("uploaded_at"),
                        "startedAt": row.get("started_at"),
                        "endedAt": row.get("ended_at"),
                    }
                )
        await write_audit(
            category="file",
            action="file.device_upload",
            outcome="success",
            actor_type="publisher",
            actor_id=publisher_id,
            actor_name=str(pub.get("username") or ""),
            resource_type="publisher",
            resource_id=publisher_id,
            resource_name=str(pub.get("username") or ""),
            message=f"آپلود {len(saved)} فایل از دستگاه «{pub.get('username')}»",
            details={
                "count": len(saved),
                "filenames": [item.get("filename") for item in saved][:20],
            },
            meta=meta_from_request(request),
        )
        return {"ok": True, "files": saved, "count": len(saved)}
    finally:
        tmp_path.unlink(missing_ok=True)
        await db.execute(
            """
            UPDATE publishers
            SET device_last_seen_at = NOW(), device_connected = TRUE
            WHERE id = %s
            """,
            (publisher_id,),
        )


async def set_desired_mode(
    publisher_id: str, mode: str, *, push: bool = True
) -> dict[str, Any] | None:
    """Legacy global mode: apply mode to every selected input (or idle clears all)."""
    cleaned = normalize_mode(mode)
    if cleaned is None:
        return None

    row = await db.fetch_one(
        "SELECT selected_inputs FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not row:
        return None

    selected = parse_selected_inputs(row.get("selected_inputs"))
    if selected:
        for item in selected:
            if cleaned == "idle":
                item["desiredMode"] = "idle"
                item["streamDesired"] = False
                item["recordDesired"] = False
            else:
                merged = merge_mode(item.get("desiredMode"), cleaned)
                item["desiredMode"] = merged
                stream, record = mode_to_flags(merged)
                item["streamDesired"] = stream
                item["recordDesired"] = record

    rolled = cleaned if not selected else rollup_mode(selected)
    updated = await db.fetch_one(
        f"""
        UPDATE publishers
        SET desired_mode = %s,
            selected_inputs = %s::jsonb,
            updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_RETURNING}
        """,
        (rolled, selected_inputs_json(selected), publisher_id),
    )
    if not updated:
        return None
    if push:
        await hub.push_desired_inputs(publisher_id, selected)
        await hub.push_desired(publisher_id, rolled)
    return updated


async def set_selected_inputs(
    publisher_id: str,
    selected: list[dict[str, Any]],
    *,
    push: bool = True,
) -> dict[str, Any] | None:
    rolled = rollup_mode(selected)
    updated = await db.fetch_one(
        f"""
        UPDATE publishers
        SET selected_inputs = %s::jsonb,
            desired_mode = %s,
            updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_RETURNING}
        """,
        (selected_inputs_json(selected), rolled, publisher_id),
    )
    if not updated:
        return None
    if push:
        # desired_inputs first so phones apply slots before seeing rollup desired
        await hub.push_desired_inputs(publisher_id, selected)
        await hub.push_desired(publisher_id, rolled)
    return updated


async def set_slot_desired_mode(
    publisher_id: str, slot: int, mode: str, *, push: bool = True
) -> dict[str, Any] | None:
    """Set absolute desired mode for one slot without touching other slots.

    Admin toggles send the full next mode (idle / streaming / recording / both)
    so stream and record can be turned off independently per slot.
    """
    cleaned = normalize_mode(mode)
    if cleaned is None:
        return None
    row = await db.fetch_one(
        "SELECT selected_inputs FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not row:
        return None
    selected = parse_selected_inputs(row.get("selected_inputs"))
    found = False
    for item in selected:
        if item["slot"] == slot:
            item["desiredMode"] = cleaned
            stream, record = mode_to_flags(cleaned)
            item["streamDesired"] = stream
            item["recordDesired"] = record
            found = True
            break
    if not found:
        return None
    return await set_selected_inputs(publisher_id, selected, push=push)


async def set_desired_video(
    publisher_id: str,
    enabled: bool,
    facing: str | None = None,
    *,
    push: bool = True,
) -> dict[str, Any] | None:
    """Device-level camera stream desired state (independent of mic slots)."""
    row = await db.fetch_one(
        "SELECT video_facing FROM publishers WHERE id = %s",
        (publisher_id,),
    )
    if not row:
        return None
    facing_norm = normalize_video_facing(
        facing if facing is not None else row.get("video_facing")
    )
    updated = await db.fetch_one(
        f"""
        UPDATE publishers
        SET desired_video = %s,
            video_facing = %s,
            video_last_error = CASE WHEN %s THEN NULL ELSE video_last_error END,
            updated_at = NOW()
        WHERE id = %s
        RETURNING {PUBLISHER_RETURNING}
        """,
        (bool(enabled), facing_norm, bool(enabled), publisher_id),
    )
    if not updated:
        return None
    if push:
        await hub.push_desired_video(
            publisher_id,
            bool(updated.get("desired_video")),
            normalize_video_facing(updated.get("video_facing")),
        )
    return updated
