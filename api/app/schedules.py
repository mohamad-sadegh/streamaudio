"""Recording / upload schedule helpers."""

from __future__ import annotations

import json
import re
from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

TEHRAN = ZoneInfo("Asia/Tehran")


def tehran_today_iso() -> str:
    """Gregorian ISO date for 'today' in Asia/Tehran (synced with panel/phone)."""
    return datetime.now(TEHRAN).date().isoformat()


DEFAULT_RECORDING_SCHEDULE: dict[str, Any] = {
    "enabled": False,
    "startTime": "16:00",
    "endTime": "18:00",
    "splitMinutes": 30,
    "deviceIds": [],
}

DEFAULT_UPLOAD_SCHEDULE: dict[str, Any] = {
    "enabled": False,
    "uploadTime": "00:00",
    "syncFromDate": tehran_today_iso(),
}


def _parse_json_obj(raw: Any) -> dict[str, Any] | None:
    if raw is None:
        return None
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return None


def _valid_time(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not TIME_RE.match(text):
        return None
    return text


def _valid_date(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    if not DATE_RE.match(text):
        return None
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return None
    return text


def _parse_device_ids(raw: Any) -> list[int]:
    if not isinstance(raw, list):
        return []
    out: list[int] = []
    seen: set[int] = set()
    for item in raw:
        try:
            device_id = int(item)
        except (TypeError, ValueError):
            continue
        if device_id in seen:
            continue
        seen.add(device_id)
        out.append(device_id)
    return out


def parse_recording_schedule(raw: Any) -> dict[str, Any]:
    data = _parse_json_obj(raw) or {}
    start = _valid_time(data.get("startTime")) or DEFAULT_RECORDING_SCHEDULE["startTime"]
    end = _valid_time(data.get("endTime")) or DEFAULT_RECORDING_SCHEDULE["endTime"]
    try:
        split = int(data.get("splitMinutes", DEFAULT_RECORDING_SCHEDULE["splitMinutes"]))
    except (TypeError, ValueError):
        split = DEFAULT_RECORDING_SCHEDULE["splitMinutes"]
    split = max(1, min(180, split))
    return {
        "enabled": bool(data.get("enabled", False)),
        "startTime": start,
        "endTime": end,
        "splitMinutes": split,
        "deviceIds": _parse_device_ids(data.get("deviceIds")),
    }


def parse_upload_schedule(raw: Any) -> dict[str, Any]:
    data = _parse_json_obj(raw) or {}
    upload_time = (
        _valid_time(data.get("uploadTime")) or DEFAULT_UPLOAD_SCHEDULE["uploadTime"]
    )
    sync_from = _valid_date(data.get("syncFromDate")) or tehran_today_iso()
    return {
        "enabled": bool(data.get("enabled", False)),
        "uploadTime": upload_time,
        "syncFromDate": sync_from,
    }


def validate_recording_schedule(body: dict[str, Any]) -> dict[str, Any]:
    start = _valid_time(body.get("startTime"))
    end = _valid_time(body.get("endTime"))
    if start is None or end is None:
        raise ValueError("زمان شروع/پایان باید به صورت HH:MM باشد")
    if start == end:
        raise ValueError("بازه ضبط نمی‌تواند صفر باشد")
    try:
        split = int(body.get("splitMinutes"))
    except (TypeError, ValueError) as err:
        raise ValueError("splitMinutes نامعتبر است") from err
    if split < 1 or split > 180:
        raise ValueError("splitMinutes باید بین ۱ و ۱۸۰ باشد")
    device_ids = _parse_device_ids(body.get("deviceIds"))
    enabled = bool(body.get("enabled", False))
    if enabled and not device_ids:
        raise ValueError("حداقل یک کانال برای ضبط انتخاب کنید")
    return {
        "enabled": enabled,
        "startTime": start,
        "endTime": end,
        "splitMinutes": split,
        "deviceIds": device_ids,
    }


def validate_upload_schedule(body: dict[str, Any]) -> dict[str, Any]:
    upload_time = _valid_time(body.get("uploadTime"))
    if upload_time is None:
        raise ValueError("زمان آپلود باید به صورت HH:MM باشد")
    sync_from = _valid_date(body.get("syncFromDate"))
    if sync_from is None:
        raise ValueError("syncFromDate باید YYYY-MM-DD باشد")
    return {
        "enabled": bool(body.get("enabled", False)),
        "uploadTime": upload_time,
        "syncFromDate": sync_from,
    }


def schedules_json(value: dict[str, Any]) -> str:
    return json.dumps(value, ensure_ascii=False)
