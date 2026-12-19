"""Selected input slots (max 8) for multi-device publisher control."""

from __future__ import annotations

import json
from typing import Any

from app.control_modes import flags_to_mode, mode_to_flags, normalize_mode

MAX_INPUTS = 8

DEFAULT_GAIN = 1.0
DEFAULT_VOLUME = 1.0
GAIN_MIN = 0.0
GAIN_MAX = 4.0
VOLUME_MIN = 0.0
VOLUME_MAX = 1.0


def clamp_gain(value: Any, default: float = DEFAULT_GAIN) -> float:
    """Admin listen gain (linear). Missing/invalid → default."""
    if value is None:
        return float(default)
    try:
        num = float(value)
    except (TypeError, ValueError):
        return float(default)
    if num != num:  # NaN
        return float(default)
    return max(GAIN_MIN, min(GAIN_MAX, num))


def clamp_volume(value: Any, default: float = DEFAULT_VOLUME) -> float:
    """Admin listen volume. Missing/invalid → default."""
    if value is None:
        return float(default)
    try:
        num = float(value)
    except (TypeError, ValueError):
        return float(default)
    if num != num:  # NaN
        return float(default)
    return max(VOLUME_MIN, min(VOLUME_MAX, num))


def parse_selected_inputs(raw: Any) -> list[dict[str, Any]]:
    """Normalize DB JSON / list into [{slot, deviceId, label, desiredMode, gain, volume}]."""
    if raw is None:
        return []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return []
    if not isinstance(raw, list):
        return []

    out: list[dict[str, Any]] = []
    used_slots: set[int] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            slot = int(item.get("slot"))
            device_id = int(item.get("deviceId"))
        except (TypeError, ValueError):
            continue
        if slot < 0 or slot >= MAX_INPUTS or slot in used_slots:
            continue
        if "streamDesired" in item or "recordDesired" in item:
            stream = bool(item.get("streamDesired", False))
            record = bool(item.get("recordDesired", False))
            mode = flags_to_mode(stream, record)
        else:
            mode = normalize_mode(str(item.get("desiredMode") or "idle")) or "idle"
            stream, record = mode_to_flags(mode)
        label = str(item.get("label") or "").strip()[:120]
        used_slots.add(slot)
        out.append(
            {
                "slot": slot,
                "deviceId": device_id,
                "label": label,
                "desiredMode": mode,
                "streamDesired": stream,
                "recordDesired": record,
                "gain": clamp_gain(item.get("gain")),
                "volume": clamp_volume(item.get("volume")),
            }
        )
        if len(out) >= MAX_INPUTS:
            break
    out.sort(key=lambda x: x["slot"])
    return out


def validate_selected_inputs(items: list[Any]) -> list[dict[str, Any]]:
    """Validate admin PUT body; assigns slots 0..n-1 if missing."""
    if not isinstance(items, list):
        raise ValueError("inputs must be a list")
    if len(items) > MAX_INPUTS:
        raise ValueError(f"maximum {MAX_INPUTS} inputs")

    out: list[dict[str, Any]] = []
    used_slots: set[int] = set()
    used_devices: set[int] = set()

    for index, item in enumerate(items):
        if not isinstance(item, dict):
            raise ValueError("each input must be an object")
        try:
            device_id = int(item.get("deviceId"))
        except (TypeError, ValueError) as err:
            raise ValueError("deviceId required") from err
        if device_id in used_devices:
            raise ValueError("duplicate deviceId")
        used_devices.add(device_id)

        if "slot" in item and item.get("slot") is not None:
            try:
                slot = int(item["slot"])
            except (TypeError, ValueError) as err:
                raise ValueError("invalid slot") from err
        else:
            slot = index
        if slot < 0 or slot >= MAX_INPUTS:
            raise ValueError("slot out of range")
        if slot in used_slots:
            raise ValueError("duplicate slot")
        used_slots.add(slot)

        if "streamDesired" in item or "recordDesired" in item:
            stream = bool(item.get("streamDesired", False))
            record = bool(item.get("recordDesired", False))
            mode = flags_to_mode(stream, record)
        else:
            mode = normalize_mode(str(item.get("desiredMode") or "idle")) or "idle"
            stream, record = mode_to_flags(mode)
        label = str(item.get("label") or "").strip()[:120]
        out.append(
            {
                "slot": slot,
                "deviceId": device_id,
                "label": label,
                "desiredMode": mode,
                "streamDesired": stream,
                "recordDesired": record,
                "gain": clamp_gain(item.get("gain")),
                "volume": clamp_volume(item.get("volume")),
            }
        )

    out.sort(key=lambda x: x["slot"])
    return out


def rollup_mode(inputs: list[dict[str, Any]], key: str = "desiredMode") -> str:
    modes = [normalize_mode(str(i.get(key) or "")) or "idle" for i in inputs]
    any_stream = any(m in {"streaming", "both"} for m in modes)
    any_record = any(m in {"recording", "both"} for m in modes)
    return flags_to_mode(any_stream, any_record)


def slot_stream_path(base_path: str, slot: int) -> str:
    return f"{base_path.rstrip('/')}/s{int(slot)}"


def video_stream_path(base_path: str) -> str:
    return f"{base_path.rstrip('/')}/video"


def normalize_video_facing(value: Any, default: str = "back") -> str:
    facing = str(value or "").strip().lower()
    if facing in {"back", "front"}:
        return facing
    return default


def match_publisher_path(base_path: str, request_path: str) -> int | None:
    """
    Return slot index if request_path is base or base/sN.
    Legacy exact base path maps to slot None (treated as legacy).
    For slot paths returns 0..7; for exact base returns -1.
    Device video path live/{id}/video returns -2.
    """
    base = (base_path or "").rstrip("/")
    path = (request_path or "").rstrip("/")
    if not base or not path:
        return None
    if path == base:
        return -1
    if path == video_stream_path(base):
        return -2
    prefix = base + "/s"
    if not path.startswith(prefix):
        return None
    rest = path[len(prefix) :]
    if not rest.isdigit():
        return None
    slot = int(rest)
    if slot < 0 or slot >= MAX_INPUTS:
        return None
    return slot


def desired_inputs_wire(selected: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "slot": item["slot"],
            "deviceId": item["deviceId"],
            "desiredMode": item["desiredMode"],
            "streamDesired": bool(item.get("streamDesired", False)),
            "recordDesired": bool(item.get("recordDesired", False)),
            "label": item.get("label") or "",
        }
        for item in selected
    ]


def selected_inputs_json(selected: list[dict[str, Any]]) -> str:
    return json.dumps(selected, ensure_ascii=False)
