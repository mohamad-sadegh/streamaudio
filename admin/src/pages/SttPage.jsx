import { useCallback, useEffect, useRef, useState } from "react";
import { Stt } from "../api.js";
import { formatDateTime } from "../formatDate.js";

const SEGMENT_MS = 4000;

function pickRecorderMime() {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/ogg;codecs=opus",
    "audio/mp4",
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "";
}

function sourceLabel(source) {
  if (source === "mic") return "میکروفون";
  if (source === "file") return "فایل";
  return source || "—";
}

function recordSegment(stream, mimeType, maxMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    let recorder;
    try {
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
    } catch (err) {
      reject(err);
      return;
    }

    const parts = [];
    let settled = false;

    const finish = (blob) => {
      if (settled) return;
      settled = true;
      resolve(blob);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) parts.push(event.data);
    };
    recorder.onerror = () => fail(new Error("خطا در ضبط میکروفون"));
    recorder.onstop = () => {
      const type = recorder.mimeType || mimeType || "audio/webm";
      finish(new Blob(parts, { type }));
    };

    const onAbort = () => {
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        finish(new Blob(parts, { type: mimeType || "audio/webm" }));
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      recorder.start();
    } catch (err) {
      signal?.removeEventListener("abort", onAbort);
      fail(err);
      return;
    }

    const timer = setTimeout(() => {
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        finish(new Blob(parts, { type: mimeType || "audio/webm" }));
      }
    }, maxMs);

    const clear = () => clearTimeout(timer);
    recorder.addEventListener("stop", clear, { once: true });
    signal?.addEventListener("abort", clear, { once: true });
  });
}

export default function SttPage() {
  const [liveText, setLiveText] = useState("");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState(null);
  const [transcripts, setTranscripts] = useState([]);
  const [fileName, setFileName] = useState("");

  const streamRef = useRef(null);
  const abortRef = useRef(null);
  const loopRef = useRef(null);
  const startedAtRef = useRef(0);
  const fileInputRef = useRef(null);

  const refreshHistory = useCallback(async () => {
    const data = await Stt.list();
    setTranscripts(data.transcripts || []);
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const data = await Stt.status();
      setStatus(data);
    } catch {
      /* ignore until first use */
    }
  }, []);

  useEffect(() => {
    refreshHistory().catch((err) => setError(err.message));
    refreshStatus();
    return () => {
      abortRef.current?.abort();
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            /* ignore */
          }
        }
      }
    };
  }, [refreshHistory, refreshStatus]);

  function stopTracks() {
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    }
  }

  async function transcribeMicBlob(blob, persist) {
    if (!blob || blob.size < 256) return "";
    const mime = blob.type || "audio/webm";
    const ext = mime.includes("mp4") ? "mp4" : mime.includes("ogg") ? "ogg" : "webm";
    const durationMs = startedAtRef.current
      ? Date.now() - startedAtRef.current
      : undefined;

    const result = await Stt.transcribe({
      blob,
      filename: `mic.${ext}`,
      source: "mic",
      persist,
      durationMs: persist ? durationMs : undefined,
    });

    refreshStatus();
    return {
      text: (result.text || "").trim(),
      transcript: result.transcript || null,
    };
  }

  async function runListenLoop(stream, mimeType, signal) {
    // Keep capturing segments continuously; transcribe prior blobs in the background.
    let chain = Promise.resolve();

    while (!signal.aborted) {
      let blob;
      try {
        blob = await recordSegment(stream, mimeType, SEGMENT_MS, signal);
      } catch (err) {
        if (err?.name === "AbortError") break;
        throw err;
      }

      if (!blob || blob.size < 256) continue;

      chain = chain
        .then(async () => {
          const { text, transcript } = await transcribeMicBlob(blob, true);
          if (!text) return;
          setLiveText((prev) => (prev ? `${prev} ${text}` : text));
          if (transcript) {
            setTranscripts((prev) => [
              transcript,
              ...prev.filter((t) => t.id !== transcript.id),
            ]);
          }
        })
        .catch((err) => {
          if (signal.aborted) return;
          setError(err.message || "تبدیل گفتار ناموفق بود");
        });
    }

    await chain;
  }

  function micPolicyAllowed() {
    try {
      const policy = document.permissionsPolicy || document.featurePolicy;
      if (policy?.allowsFeature) return policy.allowsFeature("microphone");
    } catch {
      /* ignore */
    }
    return null;
  }

  function micErrorMessage(err) {
    const name = String(err?.name || "");
    const message = String(err?.message || err || "");
    const insecure =
      typeof window !== "undefined" && window.isSecureContext === false;
    const host = typeof window !== "undefined" ? window.location.host : "";
    const policyOk = micPolicyAllowed();

    if (insecure || name === "SecurityError") {
      return (
        "میکروفون فقط روی HTTPS (یا localhost) کار می‌کند. " +
        "پنل را با آدرس امن دامنه باز کنید، نه با IP یا HTTP."
      );
    }
    if (policyOk === false) {
      return (
        "سرور با هدر Permissions-Policy میکروفون را بسته است (microphone=()). " +
        "در Caddy/nginx مقدار را به microphone=* تغییر دهید و پروکسی را reload کنید."
      );
    }
    if (name === "NotFoundError" || /not found|no device/i.test(message)) {
      return "هیچ میکروفونی پیدا نشد — اتصال لپ‌تاپ و تنظیمات ویندوز را بررسی کنید";
    }
    if (name === "NotReadableError" || name === "AbortError") {
      return "میکروفون در برنامه دیگری در حال استفاده است — آن را ببندید و دوباره تلاش کنید";
    }
    if (
      name === "NotAllowedError" ||
      name === "PermissionDeniedError" ||
      /permission/i.test(message)
    ) {
      return (
        "دسترسی میکروفون مسدود است. در نوار آدرس روی قفل/اطلاعات سایت بزنید و میکروفون را «اجازه» دهید، " +
        "سپس صفحه را یک‌بار رفرش کنید" +
        (host ? ` (سایت: ${host})` : "") +
        ". اگر اجازه داده‌اید، هدر سرور را چک کنید: Permissions-Policy نباید microphone=() باشد."
      );
    }
    return message || "فعال‌سازی میکروفون ناموفق بود";
  }

  async function startMic() {
    setError("");
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      setError(micErrorMessage({ name: "SecurityError" }));
      return;
    }
    if (micPolicyAllowed() === false) {
      setError(micErrorMessage({ name: "NotAllowedError" }));
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        "مرورگر API میکروفون ندارد. از Chrome/Edge به‌روز و روی HTTPS استفاده کنید.",
      );
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setError("ضبط صدا در این مرورگر در دسترس نیست");
      return;
    }

    setBusy(true);
    try {
      // Prefer simple constraint first — strict constraints can fail on some devices.
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
          },
        });
      } catch (firstErr) {
        if (
          firstErr?.name === "OverconstrainedError" ||
          firstErr?.name === "NotFoundError"
        ) {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw firstErr;
        }
      }
      streamRef.current = stream;
      setLiveText("");
      startedAtRef.current = Date.now();

      const controller = new AbortController();
      abortRef.current = controller;
      const mimeType = pickRecorderMime();

      setListening(true);
      setBusy(false);

      const loop = runListenLoop(stream, mimeType, controller.signal)
        .catch((err) => {
          if (err?.name !== "AbortError") {
            setError(err.message || "خطا در شنود میکروفون");
          }
        })
        .finally(() => {
          stopTracks();
          setListening(false);
          setBusy(false);
        });
      loopRef.current = loop;
    } catch (err) {
      stopTracks();
      setError(micErrorMessage(err));
      setBusy(false);
      setListening(false);
    }
  }

  async function stopMic() {
    setBusy(true);
    setError("");
    abortRef.current?.abort();
    try {
      await loopRef.current;
    } catch {
      /* ignore */
    }
    loopRef.current = null;
    abortRef.current = null;
    stopTracks();
    setListening(false);
    setBusy(false);
  }

  async function onFileChange(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    setError("");
    setBusy(true);
    setFileName(file.name);
    try {
      const result = await Stt.transcribe({
        blob: file,
        filename: file.name,
        source: "file",
        persist: true,
      });
      const text = (result.text || "").trim();
      setLiveText(text);
      if (!text) {
        setError("گفتاری در فایل تشخیص داده نشد");
      }
      if (result.transcript) {
        setTranscripts((prev) => [
          result.transcript,
          ...prev.filter((t) => t.id !== result.transcript.id),
        ]);
      } else {
        await refreshHistory();
      }
      refreshStatus();
    } catch (err) {
      setError(err.message || "تبدیل فایل ناموفق بود");
    } finally {
      setBusy(false);
    }
  }

  async function removeTranscript(id) {
    if (!confirm("این متن از تاریخچه حذف شود؟")) return;
    setError("");
    try {
      await Stt.remove(id);
      setTranscripts((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      setError(err.message);
    }
  }

  const modelHint = status?.ready
    ? `مدل ${status.model} آماده`
    : status?.error
      ? `خطای مدل: ${status.error}`
      : "مدل در اولین تبدیل بارگذاری می‌شود";

  return (
    <main className="page stt-page">
      <header className="page-header">
        <div>
          <h1>گفتار به متن</h1>
          <p className="muted small" style={{ margin: "0.35rem 0 0" }}>
            تبدیل گفتار فارسی با میکروفون لپ‌تاپ یا فایل صوتی. فقط کیفیت فارسی مهم است.
          </p>
        </div>
        <div className="page-header-actions">
          <span className="status-pill">
            <span className={`dot ${status?.ready ? "on" : ""}`} />
            {modelHint}
          </span>
        </div>
      </header>

      {error ? <p className="error">{error}</p> : null}

      <section className="panel stt-controls">
        <div className="stt-actions">
          {!listening ? (
            <button type="button" onClick={startMic} disabled={busy}>
              شروع میکروفون
            </button>
          ) : (
            <button type="button" className="danger" onClick={stopMic} disabled={busy}>
              توقف
            </button>
          )}
          <button
            type="button"
            className="ghost"
            disabled={busy || listening}
            onClick={() => fileInputRef.current?.click()}
          >
            انتخاب فایل صوتی
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.webm,.wav,.mp3,.m4a,.ogg,.flac,.opus,.aac"
            hidden
            onChange={onFileChange}
          />
          {listening ? (
            <span className="status-pill stt-live-pill">
              <span className="dot on" />
              در حال شنیدن…
            </span>
          ) : null}
          {busy && !listening ? (
            <span className="muted small">در حال پردازش…</span>
          ) : null}
          {fileName ? (
            <span className="muted small" dir="ltr">
              {fileName}
            </span>
          ) : null}
        </div>
        <p className="muted small stt-hint">
          هر چند ثانیه گفتار فارسی به متن تبدیل و در تاریخچه ذخیره می‌شود. می‌توانید فایل
          صوتی هم بارگذاری کنید. میکروفون فقط روی HTTPS یا localhost کار می‌کند؛ اگر قبلاً
          رد کرده باشید از آیکون قفل کنار آدرس، میکروفون را Allow کنید و صفحه را رفرش کنید.
        </p>
      </section>

      <section className="panel stt-live-panel">
        <div className="manage-section-head">
          <h2>متن جاری</h2>
          {liveText ? (
            <button type="button" className="ghost" onClick={() => setLiveText("")}>
              پاک کردن
            </button>
          ) : null}
        </div>
        <div className={`stt-live-text ${liveText ? "" : "is-empty"}`} aria-live="polite">
          {liveText || "هنوز متنی نیست. میکروفون را روشن کنید یا فایل بفرستید."}
        </div>
      </section>

      <section className="panel">
        <div className="manage-section-head">
          <h2>تاریخچه</h2>
          <span className="muted small">
            {transcripts.length.toLocaleString("fa-IR")} مورد
          </span>
        </div>
        <div className="table stt-history">
          {transcripts.length === 0 ? (
            <p className="muted">هنوز تاریخچه‌ای نیست.</p>
          ) : (
            transcripts.map((t) => (
              <article key={t.id} className="row stt-history-row">
                <div className="stt-history-meta">
                  <span className="status-pill">{sourceLabel(t.source)}</span>
                  <span className="muted small">{formatDateTime(t.createdAt)}</span>
                  {t.filename ? (
                    <span className="muted small" dir="ltr">
                      {t.filename}
                    </span>
                  ) : null}
                </div>
                <p className="stt-history-text">{t.text}</p>
                <div className="stt-history-actions">
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      navigator.clipboard?.writeText(t.text).catch(() => {});
                    }}
                  >
                    کپی
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => removeTranscript(t.id)}
                  >
                    حذف
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
