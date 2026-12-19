"""Parse User-Agent strings into a human-readable device description."""

from __future__ import annotations

import re
from typing import Any


_PEJVAK_RE = re.compile(
    r"Pejvak/([\d.]+)\s*\((.+);\s*Android\s*([^)]+)\)",
    re.IGNORECASE,
)


def parse_user_agent(user_agent: str | None) -> dict[str, str]:
    ua = (user_agent or "").strip()
    if not ua:
        return {
            "device_label": "نامشخص",
            "browser": "",
            "os": "",
            "device_type": "unknown",
        }

    pejvak = _PEJVAK_RE.search(ua)
    if pejvak:
        version, model, android = pejvak.group(1), pejvak.group(2).strip(), pejvak.group(3).strip()
        return {
            "device_label": f"{model} · Android {android}",
            "browser": f"Pejvak {version}",
            "os": f"Android {android}",
            "device_type": "phone",
        }

    if ua.lower().startswith("okhttp/"):
        return {
            "device_label": f"اپ اندروید ({ua})",
            "browser": ua,
            "os": "Android",
            "device_type": "phone",
        }

    browser = _detect_browser(ua)
    os_name = _detect_os(ua)
    device_type = _detect_device_type(ua)
    parts = [p for p in (browser, os_name) if p]
    label = " / ".join(parts) if parts else ua[:80]
    return {
        "device_label": label,
        "browser": browser,
        "os": os_name,
        "device_type": device_type,
    }


def request_client_meta(
    *,
    ip: str = "",
    user_agent: str | None = None,
) -> dict[str, Any]:
    parsed = parse_user_agent(user_agent)
    ua = (user_agent or "").strip()[:512]
    return {
        "ip": (ip or "")[:64],
        "user_agent": ua,
        "device_label": parsed["device_label"][:160],
        "browser": parsed["browser"][:80],
        "os": parsed["os"][:80],
        "device_type": parsed["device_type"][:32],
    }


def _detect_browser(ua: str) -> str:
    patterns = (
        (r"Edg(?:e|A|iOS)?/([\d.]+)", "Edge"),
        (r"OPR/([\d.]+)", "Opera"),
        (r"Firefox/([\d.]+)", "Firefox"),
        (r"Chrome/([\d.]+)", "Chrome"),
        (r"Version/([\d.]+).*Safari/", "Safari"),
        (r"Safari/([\d.]+)", "Safari"),
    )
    for pattern, name in patterns:
        match = re.search(pattern, ua)
        if match:
            version = match.group(1).split(".")[0]
            return f"{name} {version}"
    return ""


def _detect_os(ua: str) -> str:
    if "Android" in ua:
        match = re.search(r"Android ([\d.]+)", ua)
        return f"Android {match.group(1)}" if match else "Android"
    if "iPhone" in ua or "iPad" in ua or "iPod" in ua:
        match = re.search(r"OS ([\d_]+)", ua)
        version = match.group(1).replace("_", ".") if match else ""
        return f"iOS {version}".strip()
    if "Windows NT 10.0" in ua:
        return "Windows 10/11"
    if "Windows NT 6.3" in ua:
        return "Windows 8.1"
    if "Windows NT 6.1" in ua:
        return "Windows 7"
    if "Windows" in ua:
        return "Windows"
    if "Mac OS X" in ua or "Macintosh" in ua:
        match = re.search(r"Mac OS X ([\d_]+)", ua)
        version = match.group(1).replace("_", ".") if match else ""
        return f"macOS {version}".strip()
    if "CrOS" in ua:
        return "Chrome OS"
    if "Linux" in ua:
        return "Linux"
    return ""


def _detect_device_type(ua: str) -> str:
    lowered = ua.lower()
    if "ipad" in lowered or "tablet" in lowered:
        return "tablet"
    if "mobi" in lowered or "iphone" in lowered or "android" in lowered:
        return "mobile"
    return "desktop"
