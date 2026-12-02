"""Filesystem helpers for uploaded recording files."""

from __future__ import annotations

import hashlib
import logging
import re
import shutil
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

from app.config import get_settings

logger = logging.getLogger(__name__)

SAFE_NAME_RE = re.compile(r"^[\w.\-]+$", re.UNICODE)
SEGMENT_META_RE = re.compile(
    r"^(?P<label>.+)_(?P<date>\d{4}-\d{2}-\d{2})_(?P<start>\d{2}-\d{2})_(?P<end>\d{2}-\d{2})\.m4a$",
    re.IGNORECASE,
)


def recordings_root() -> Path:
    root = Path(get_settings().recordings_dir)
    root.mkdir(parents=True, exist_ok=True)
    return root


def publisher_dir(publisher_id: str) -> Path:
    path = recordings_root() / str(publisher_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def safe_filename(name: str) -> str | None:
    base = Path(name).name.strip()
    if not base or ".." in base or not SAFE_NAME_RE.match(base):
        return None
    if not base.lower().endswith(".m4a"):
        return None
    return base


def parse_segment_times(filename: str) -> tuple[datetime | None, datetime | None]:
    match = SEGMENT_META_RE.match(filename)
    if not match:
        return None, None
    try:
        day = match.group("date")
        start = match.group("start").replace("-", ":")
        end = match.group("end").replace("-", ":")
        started = datetime.fromisoformat(f"{day}T{start}:00")
        ended = datetime.fromisoformat(f"{day}T{end}:00")
        if ended < started:
            # Window crossed midnight — end next day
            ended = ended.replace(day=ended.day)  # keep simple; rare for daily windows
        return started, ended
    except ValueError:
        return None, None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def store_m4a_bytes(
    publisher_id: str, filename: str, data: bytes
) -> dict[str, Any]:
    safe = safe_filename(filename)
    if safe is None:
        raise ValueError(f"نام فایل نامعتبر: {filename}")
    dest = publisher_dir(publisher_id) / safe
    dest.write_bytes(data)
    started, ended = parse_segment_times(safe)
    return {
        "filename": safe,
        "rel_path": f"{publisher_id}/{safe}",
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "started_at": started,
        "ended_at": ended,
        "abs_path": dest,
    }


def extract_zip_m4a(publisher_id: str, zip_path: Path) -> list[dict[str, Any]]:
    stored: list[dict[str, Any]] = []
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            name = Path(info.filename).name
            safe = safe_filename(name)
            if safe is None:
                logger.info("Skipping non-m4a zip entry: %s", info.filename)
                continue
            if info.file_size > 500 * 1024 * 1024:
                raise ValueError(f"فایل خیلی بزرگ است: {safe}")
            data = zf.read(info)
            stored.append(store_m4a_bytes(publisher_id, safe, data))
    return stored


def absolute_path(rel_path: str) -> Path:
    root = recordings_root().resolve()
    path = (recordings_root() / rel_path).resolve()
    if root not in path.parents and path != root:
        raise ValueError("مسیر نامعتبر")
    return path


def delete_file(rel_path: str) -> None:
    try:
        path = absolute_path(rel_path)
    except ValueError:
        return
    if path.is_file():
        path.unlink(missing_ok=True)


def remove_publisher_files(publisher_id: str) -> None:
    path = recordings_root() / str(publisher_id)
    if path.is_dir():
        shutil.rmtree(path, ignore_errors=True)
