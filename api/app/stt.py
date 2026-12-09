"""Persian speech-to-text via local faster-whisper."""

from __future__ import annotations

import logging
import os
import tempfile
import threading
from pathlib import Path

from app.config import get_settings

logger = logging.getLogger(__name__)

_model = None
_model_lock = threading.Lock()
_infer_lock = threading.Lock()
_load_error: str | None = None


def status() -> dict:
    settings = get_settings()
    return {
        "ready": _model is not None,
        "loading": _model is None and _load_error is None,
        "error": _load_error,
        "model": settings.whisper_model,
        "device": settings.whisper_device,
        "language": "fa",
    }


def _ensure_model():
    global _model, _load_error
    if _model is not None:
        return _model
    with _model_lock:
        if _model is not None:
            return _model
        settings = get_settings()
        cache_dir = Path(settings.whisper_cache_dir)
        try:
            cache_dir.mkdir(parents=True, exist_ok=True)
        except OSError as err:
            _load_error = f"نمی‌توان پوشه مدل را ساخت: {err}"
            raise RuntimeError(_load_error) from err

        os.environ.setdefault("HF_HOME", str(cache_dir / "hf"))
        os.environ.setdefault("TRANSFORMERS_CACHE", str(cache_dir / "hf"))

        try:
            from faster_whisper import WhisperModel

            logger.info(
                "Loading Whisper model=%s device=%s compute=%s cache=%s",
                settings.whisper_model,
                settings.whisper_device,
                settings.whisper_compute_type,
                cache_dir,
            )
            _model = WhisperModel(
                settings.whisper_model,
                device=settings.whisper_device,
                compute_type=settings.whisper_compute_type,
                download_root=str(cache_dir),
            )
            _load_error = None
            logger.info("Whisper model ready")
            return _model
        except Exception as err:  # noqa: BLE001
            _load_error = str(err)
            logger.exception("Failed to load Whisper model")
            raise RuntimeError(f"بارگذاری مدل گفتار ناموفق بود: {err}") from err


def transcribe_file(path: str | Path) -> str:
    """Transcribe an audio file as Persian. Returns trimmed text."""
    model = _ensure_model()
    settings = get_settings()
    with _infer_lock:
        segments, _info = model.transcribe(
            str(path),
            language="fa",
            task="transcribe",
            vad_filter=True,
            beam_size=settings.whisper_beam_size,
            best_of=settings.whisper_beam_size,
            condition_on_previous_text=True,
        )
        parts: list[str] = []
        for segment in segments:
            text = (segment.text or "").strip()
            if text:
                parts.append(text)
    return " ".join(parts).strip()


def transcribe_bytes(data: bytes, suffix: str = ".webm") -> str:
    if not data:
        return ""
    suffix = suffix if suffix.startswith(".") else f".{suffix}"
    fd, tmp_path = tempfile.mkstemp(prefix="stt_", suffix=suffix)
    os.close(fd)
    try:
        with open(tmp_path, "wb") as f:
            f.write(data)
        return transcribe_file(tmp_path)
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
