"""In-memory WebSocket hub for paired publisher phones."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from fastapi import WebSocket

from app.publisher_inputs import desired_inputs_wire

logger = logging.getLogger(__name__)


class ControlHub:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._sockets: dict[str, WebSocket] = {}

    async def connect(self, publisher_id: str, ws: WebSocket) -> None:
        async with self._lock:
            previous = self._sockets.get(publisher_id)
            self._sockets[publisher_id] = ws
        if previous is not None and previous is not ws:
            try:
                await previous.close(code=4000)
            except Exception:  # noqa: BLE001
                logger.debug("Failed closing previous device socket for %s", publisher_id)

    async def disconnect(self, publisher_id: str, ws: WebSocket) -> None:
        async with self._lock:
            current = self._sockets.get(publisher_id)
            if current is ws:
                self._sockets.pop(publisher_id, None)

    def is_connected(self, publisher_id: str) -> bool:
        return publisher_id in self._sockets

    async def send_json(self, publisher_id: str, payload: dict[str, Any]) -> bool:
        async with self._lock:
            ws = self._sockets.get(publisher_id)
        if ws is None:
            return False
        try:
            await ws.send_text(json.dumps(payload, ensure_ascii=False))
            return True
        except Exception as err:  # noqa: BLE001
            # Do NOT drop the socket on a single send failure — that made the admin
            # panel report "دستگاه قطع شد" while the phone was mid-upload.
            logger.warning("Device send failed for %s: %s", publisher_id, err)
            return False

    async def push_desired(self, publisher_id: str, mode: str) -> bool:
        return await self.send_json(
            publisher_id,
            {"type": "desired", "mode": mode},
        )

    async def push_desired_inputs(
        self, publisher_id: str, selected: list[dict[str, Any]]
    ) -> bool:
        return await self.send_json(
            publisher_id,
            {
                "type": "desired_inputs",
                "inputs": desired_inputs_wire(selected),
            },
        )

    async def push_desired_video(
        self, publisher_id: str, enabled: bool, facing: str = "back"
    ) -> bool:
        facing_norm = facing if facing in {"back", "front"} else "back"
        return await self.send_json(
            publisher_id,
            {
                "type": "desired_video",
                "enabled": bool(enabled),
                "facing": facing_norm,
            },
        )

    async def push_noise_filter(self, publisher_id: str, level: int) -> bool:
        level = max(0, min(100, int(level)))
        return await self.send_json(
            publisher_id,
            {
                "type": "noise_filter",
                "level": level,
                "enabled": level > 0,
            },
        )

    async def push_schedules(
        self,
        publisher_id: str,
        recording_schedule: dict[str, Any],
        upload_schedule: dict[str, Any],
    ) -> bool:
        return await self.send_json(
            publisher_id,
            {
                "type": "schedules",
                "recordingSchedule": recording_schedule,
                "uploadSchedule": upload_schedule,
            },
        )

    async def push_unlock_expression(
        self, publisher_id: str, expression: str
    ) -> bool:
        return await self.send_json(
            publisher_id,
            {
                "type": "unlock_expression",
                "expression": expression,
            },
        )

    async def push_sync_now(self, publisher_id: str) -> bool:
        return await self.send_json(publisher_id, {"type": "sync_now"})

    async def push_upload_files(
        self, publisher_id: str, filenames: list[str]
    ) -> bool:
        return await self.send_json(
            publisher_id,
            {"type": "upload_files", "filenames": filenames},
        )

    async def push_request_phone_files(self, publisher_id: str) -> bool:
        return await self.send_json(
            publisher_id, {"type": "request_phone_files"}
        )


hub = ControlHub()
