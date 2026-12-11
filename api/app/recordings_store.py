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
# New: EX1_05.08.24_16.45.m4a (Jalali YY.MM.DD_HH.MM)
SEGMENT_JALALI_RE = re.compile(
    r"^(?P<label>.+)_(?P<yy>\d{2})\.(?P<jm>\d{2})\.(?P<jd>\d{2})_(?P<hh>\d{2})\.(?P<mm>\d{2})\.m4a$",
    re.IGNORECASE,
)
# Legacy: Label_2024-08-24_16-45_17-00.m4a
SEGMENT_META_RE = re.compile(
    r"^(?P<label>.+)_(?P<date>\d{4}-\d{2}-\d{2})_(?P<start>\d{2}-\d{2})_(?P<end>\d{2}-\d{2})\.m4a$",
    re.IGNORECASE,
)
# Manual phone capture: Recording_20261211_163045.m4a
SEGMENT_COMPACT_RE = re.compile(
    r"^(?P<label>.+_)?(?P<y>\d{4})(?P<m>\d{2})(?P<d>\d{2})_(?P<hh>\d{2})(?P<mm>\d{2})(?P<ss>\d{2})?\.m4a$",
    re.IGNORECASE,
)


def _jalali_to_gregorian(jy: int, jm: int, jd: int) -> tuple[int, int, int]:
    """Convert Jalali Y/M/D to Gregorian Y/M/D (same algorithm as Android JalaliDate)."""
    jy2 = jy + 1595
    days = -355668 + (365 * jy2) + ((jy2 // 33) * 8) + (((jy2 % 33) + 3) // 4) + jd
    days += (jm - 1) * 31 if jm < 7 else ((jm - 7) * 30 + 186)
    gy = 400 * (days // 146097)
    days %= 146097
    if days > 36524:
        days -= 1
        gy += 100 * (days // 36524)
        days %= 36524
        if days >= 365:
            days += 1
    gy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        gy += (days - 1) // 365
        days = (days - 1) % 365
    gd = days + 1
    leap = (gy % 4 == 0 and gy % 100 != 0) or gy % 400 == 0
    sal_a = [0, 31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    gm = 0
    while gm < 13 and gd > sal_a[gm]:
        gd -= sal_a[gm]
        gm += 1
    return gy, gm, gd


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
    lower = base.lower()
    if lower.endswith(".m4a.sae") or lower.endswith(".m4a"):
        return base
    return None


def is_sealed_name(name: str) -> bool:
    return name.lower().endswith(".m4a.sae")


def logical_m4a_name(stored_name: str) -> str:
    if is_sealed_name(stored_name):
        return stored_name[: -len(".sae")]
    return stored_name


def manifest_filename(filename: str, rel_path: str, encrypted: bool) -> str:
    """Name the phone uses locally so upload sync can skip files already stored."""
    if encrypted:
        return Path(rel_path).name
    return filename


def parse_segment_times(filename: str) -> tuple[datetime | None, datetime | None]:
    jalali = SEGMENT_JALALI_RE.match(filename)
    if jalali:
        try:
            yy = int(jalali.group("yy"))
            jm = int(jalali.group("jm"))
            jd = int(jalali.group("jd"))
            hh = int(jalali.group("hh"))
            mm = int(jalali.group("mm"))
            jy = 1400 + yy if yy < 100 else yy
            gy, gm, gd = _jalali_to_gregorian(jy, jm, jd)
            started = datetime(gy, gm, gd, hh, mm, 0)
            return started, started
        except ValueError:
            return None, None

    match = SEGMENT_META_RE.match(filename)
    if match:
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

    compact = SEGMENT_COMPACT_RE.match(filename)
    if compact:
        try:
            started = datetime(
                int(compact.group("y")),
                int(compact.group("m")),
                int(compact.group("d")),
                int(compact.group("hh")),
                int(compact.group("mm")),
                int(compact.group("ss") or 0),
            )
            return started, started
        except ValueError:
            return None, None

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


def store_recording_bytes(
    publisher_id: str, filename: str, data: bytes
) -> dict[str, Any]:
    safe = safe_filename(filename)
    if safe is None:
        raise ValueError(f"نام فایل نامعتبر: {filename}")
    encrypted = is_sealed_name(safe)
    if encrypted and (len(data) < 64 or not data.startswith(b"SAE1")):
        raise ValueError(f"فایل رمزشده نامعتبر است: {safe}")
    logical = logical_m4a_name(safe)
    dest = publisher_dir(publisher_id) / safe
    dest.write_bytes(data)
    started, ended = parse_segment_times(logical)
    return {
        "filename": logical,
        "stored_name": safe,
        "rel_path": f"{publisher_id}/{safe}",
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "started_at": started,
        "ended_at": ended,
        "encrypted": encrypted,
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
            stored.append(store_recording_bytes(publisher_id, safe, data))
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


def delete_files(rel_paths: list[str]) -> int:
    """Best-effort unlink for many recordings. Returns how many paths were removed."""
    removed = 0
    for rel in rel_paths:
        try:
            path = absolute_path(rel)
        except ValueError:
            continue
        if path.is_file():
            path.unlink(missing_ok=True)
            removed += 1
    return removed


def remove_publisher_files(publisher_id: str) -> None:
    path = recordings_root() / str(publisher_id)
    if path.is_dir():
        shutil.rmtree(path, ignore_errors=True)
