"""Shared desired/actual mode helpers for remote device control."""

from __future__ import annotations

CONTROL_MODES = frozenset({"idle", "streaming", "recording", "both"})


def normalize_mode(mode: str | None) -> str | None:
    if mode is None:
        return None
    cleaned = mode.strip().lower()
    if cleaned not in CONTROL_MODES:
        return None
    return cleaned


def mode_to_flags(mode: str | None) -> tuple[bool, bool]:
    cleaned = normalize_mode(mode) or "idle"
    if cleaned == "both":
        return True, True
    if cleaned == "streaming":
        return True, False
    if cleaned == "recording":
        return False, True
    return False, False


def flags_to_mode(stream: bool, record: bool) -> str:
    if stream and record:
        return "both"
    if stream:
        return "streaming"
    if record:
        return "recording"
    return "idle"


def merge_mode(current: str | None, requested: str | None) -> str:
    """
    Apply a mode change while allowing stream/record independence.
    - idle clears both
    - streaming turns stream on (keeps record)
    - recording turns record on (keeps stream)
    - both turns both on
    """
    req = normalize_mode(requested)
    if req is None:
        return normalize_mode(current) or "idle"
    if req == "idle":
        return "idle"
    cur_stream, cur_record = mode_to_flags(current)
    req_stream, req_record = mode_to_flags(req)
    if req == "streaming":
        return flags_to_mode(True, cur_record)
    if req == "recording":
        return flags_to_mode(cur_stream, True)
    if req == "both":
        return "both"
    return flags_to_mode(req_stream, req_record)
