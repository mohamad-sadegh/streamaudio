"""In-memory available inputs, actual inputs, and telemetry for publishers."""

from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any

TELEMETRY_MAX = 120
PHONE_FILES_MAX = 2000


class DeviceStateStore:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._available: dict[str, list[dict[str, Any]]] = {}
        self._actual: dict[str, list[dict[str, Any]]] = {}
        self._telemetry: dict[str, deque[dict[str, Any]]] = {}
        self._phone_files: dict[str, dict[str, Any]] = {}

    def set_available(self, publisher_id: str, devices: list[dict[str, Any]]) -> None:
        cleaned: list[dict[str, Any]] = []
        for item in devices:
            if not isinstance(item, dict):
                continue
            try:
                device_id = int(item.get("id"))
            except (TypeError, ValueError):
                continue
            cleaned.append(
                {
                    "id": device_id,
                    "label": str(item.get("label") or "").strip()[:120],
                    "type": int(item.get("type") or 0),
                }
            )
        with self._lock:
            self._available[publisher_id] = cleaned

    def get_available(self, publisher_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._available.get(publisher_id) or [])

    def set_actual(self, publisher_id: str, inputs: list[dict[str, Any]]) -> None:
        cleaned: list[dict[str, Any]] = []
        for item in inputs:
            if not isinstance(item, dict):
                continue
            try:
                slot = int(item.get("slot"))
                device_id = int(item.get("deviceId"))
            except (TypeError, ValueError):
                continue
            mode = str(item.get("mode") or "idle").strip().lower()
            error = item.get("error")
            error_text = None
            if error is not None:
                error_text = str(error).strip()[:500] or None
            cleaned.append(
                {
                    "slot": slot,
                    "deviceId": device_id,
                    "mode": mode,
                    "error": error_text,
                }
            )
        with self._lock:
            self._actual[publisher_id] = cleaned

    def get_actual(self, publisher_id: str) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._actual.get(publisher_id) or [])

    def clear(self, publisher_id: str) -> None:
        with self._lock:
            self._available.pop(publisher_id, None)
            self._actual.pop(publisher_id, None)
            self._telemetry.pop(publisher_id, None)
            self._phone_files.pop(publisher_id, None)

    def set_phone_files(self, publisher_id: str, files: list[dict[str, Any]]) -> None:
        cleaned: list[dict[str, Any]] = []
        for item in files:
            if not isinstance(item, dict):
                continue
            filename = str(item.get("filename") or "").strip()
            if not filename or ".." in filename or "/" in filename or "\\" in filename:
                continue
            lower = filename.lower()
            if not (lower.endswith(".m4a.sae") or lower.endswith(".m4a")):
                continue
            try:
                size_bytes = int(item.get("sizeBytes") or item.get("size_bytes") or 0)
            except (TypeError, ValueError):
                size_bytes = 0
            cleaned.append(
                {
                    "filename": filename[:240],
                    "sizeBytes": max(0, size_bytes),
                    "sealed": bool(item.get("sealed")),
                    "synced": bool(item.get("synced")),
                    "inProgress": bool(item.get("inProgress")),
                }
            )
            if len(cleaned) >= PHONE_FILES_MAX:
                break
        with self._lock:
            self._phone_files[publisher_id] = {
                "files": cleaned,
                "reportedAt": time.time(),
            }

    def get_phone_files(self, publisher_id: str) -> dict[str, Any]:
        with self._lock:
            entry = self._phone_files.get(publisher_id)
            if not entry:
                return {"files": [], "reportedAt": None}
            return {
                "files": list(entry.get("files") or []),
                "reportedAt": entry.get("reportedAt"),
            }

    def clear_phone_files(self, publisher_id: str) -> None:
        with self._lock:
            self._phone_files.pop(publisher_id, None)

    def add_telemetry(self, publisher_id: str, sample: dict[str, Any]) -> None:
        point = {
            "slot": int(sample.get("slot", 0)),
            "bitrateKbps": float(sample.get("bitrateKbps") or 0),
            "rttMs": float(sample.get("rttMs") or 0),
            "packetsLost": int(sample.get("packetsLost") or 0),
            "bytesSent": int(sample.get("bytesSent") or 0),
            "ts": float(sample.get("ts") or time.time() * 1000),
        }
        with self._lock:
            buf = self._telemetry.get(publisher_id)
            if buf is None:
                buf = deque(maxlen=TELEMETRY_MAX)
                self._telemetry[publisher_id] = buf
            buf.append(point)

    def get_telemetry(self, publisher_id: str) -> list[dict[str, Any]]:
        with self._lock:
            buf = self._telemetry.get(publisher_id)
            if not buf:
                return []
            return list(buf)


device_state = DeviceStateStore()
