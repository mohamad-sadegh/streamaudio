import { useEffect, useRef, useState } from "react";
import { Publishers } from "../api.js";
import { startWhep } from "../whep.js";

const RECONNECT_MS = 2500;
const RECONNECT_MAX_MS = 30000;

function friendlyWhepError(err) {
  const raw = String(err?.message || err || "");
  if (/no stream is available/i.test(raw) || /\(404\).*no stream/i.test(raw)) {
    return "ویدیو روی سرور هنوز آماده نیست — منتظر انتشار گوشی…";
  }
  if (/404/.test(raw)) {
    return "مسیر ویدیو پیدا نشد (۴۰۴).";
  }
  return raw || "اتصال برقرار نشد";
}

function isNoStreamError(err) {
  const raw = String(err?.message || err || "");
  return /no stream is available/i.test(raw) || /\(404\)/.test(raw);
}

export default function VideoWatchPanel({
  publisherId,
  active,
  deviceError = "",
  facing = "back",
  canControl = false,
  controlBusy = false,
  desiredOn = false,
  onStart,
  onStop,
  onFacing,
}) {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [wantWatch, setWantWatch] = useState(false);
  const videoElRef = useRef(null);
  const sessionRef = useRef(null);
  const reconnectTimer = useRef(null);
  const connectingRef = useRef(false);
  const attemptRef = useRef(0);
  const mediaStreamRef = useRef(null);

  function clearReconnect() {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }

  async function stopSession() {
    clearReconnect();
    connectingRef.current = false;
    const session = sessionRef.current;
    sessionRef.current = null;
    mediaStreamRef.current = null;
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
    if (session) {
      try {
        await session.stop();
      } catch {
        /* ignore */
      }
    }
  }

  useEffect(() => {
    if (!active) {
      setWantWatch(false);
      stopSession().then(() => setStatus("idle"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (deviceError && wantWatch) {
      clearReconnect();
      setError(deviceError);
      setStatus("idle");
    }
  }, [deviceError, wantWatch]);

  useEffect(() => {
    if (!wantWatch || !active || deviceError) return undefined;

    let cancelled = false;

    async function connect() {
      if (cancelled || connectingRef.current) return;
      connectingRef.current = true;
      setError("");
      setStatus("connecting");
      try {
        await sessionRef.current?.stop();
        sessionRef.current = null;
        mediaStreamRef.current = null;
        if (videoElRef.current) videoElRef.current.srcObject = null;

        const tokenData = await Publishers.listenToken(publisherId, null, "video");
        if (cancelled) return;
        const session = await startWhep({
          whepUrl: tokenData.whepUrl,
          authorization: tokenData.authorization,
          recvAudio: false,
          recvVideo: true,
          onTrack: (mediaStream) => {
            if (cancelled) return;
            mediaStreamRef.current = mediaStream;
            const el = videoElRef.current;
            if (el) {
              el.srcObject = mediaStream;
              el.playsInline = true;
              el.muted = true;
              if ("playsInline" in el) el.setAttribute("playsinline", "true");
              el.play().catch(() => {});
            }
          },
          onConnectionState: (state) => {
            if (cancelled) return;
            setStatus(state);
            if (state === "failed" || state === "disconnected") {
              setError("اتصال قطع شد — تلاش مجدد…");
              scheduleReconnect();
            }
          },
        });
        if (cancelled) {
          await session.stop();
          return;
        }
        sessionRef.current = session;
        attemptRef.current = 0;
        setStatus("connected");
        setError("");
      } catch (err) {
        if (cancelled) return;
        setStatus("idle");
        setError(friendlyWhepError(err));
        scheduleReconnect({ noStream: isNoStreamError(err) });
      } finally {
        connectingRef.current = false;
      }
    }

    function scheduleReconnect({ noStream = false } = {}) {
      clearReconnect();
      if (!wantWatch || !active || cancelled || deviceError) return;
      attemptRef.current += 1;
      const exp = Math.min(
        RECONNECT_MAX_MS,
        RECONNECT_MS * 2 ** Math.min(attemptRef.current - 1, 4),
      );
      const delay = noStream ? Math.max(exp, 5000) : exp;
      reconnectTimer.current = setTimeout(() => {
        connect().catch(() => {});
      }, delay);
    }

    attemptRef.current = 0;
    connect().catch(() => {});

    return () => {
      cancelled = true;
      clearReconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantWatch, active, publisherId, deviceError]);

  useEffect(() => {
    return () => {
      stopSession().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const live = active || desiredOn;
  const watching = wantWatch && (status === "connected" || status === "connecting");

  return (
    <article className={`slot-card video-card ${live ? "live" : ""}`}>
      <div className="slot-card-head">
        <div className="slot-card-title">
          <span className={`dot ${live ? "on" : ""}`} />
          <strong>دوربین</strong>
        </div>
        <div className="slot-card-status">
          <span className={`live-pill ${live ? "hot" : ""}`}>
            {live ? "فعال" : "آماده"}
          </span>
          <button
            type="button"
            className={`slot-listen-toggle${watching ? " listening" : ""}${live ? " hot" : ""}`}
            disabled={!active || Boolean(deviceError)}
            title={watching ? "توقف تماشا" : "شروع تماشا"}
            aria-label={watching ? "توقف تماشا" : "شروع تماشا"}
            onClick={() => {
              if (watching) {
                setWantWatch(false);
                stopSession().then(() => setStatus("idle"));
              } else {
                setWantWatch(true);
              }
            }}
          >
            <span aria-hidden>{watching ? "⏹" : "▶"}</span>
          </button>
        </div>
      </div>

      <div className="video-controls">
        <button
          type="button"
          disabled={!canControl || controlBusy || desiredOn}
          onClick={() => onStart?.()}
        >
          شروع ویدیو
        </button>
        <button
          type="button"
          disabled={!canControl || controlBusy || !desiredOn}
          onClick={() => onStop?.()}
        >
          توقف ویدیو
        </button>
        <div className="video-facing" role="group" aria-label="دوربین">
          <button
            type="button"
            className={facing === "back" ? "on" : ""}
            disabled={!canControl || controlBusy}
            onClick={() => onFacing?.("back")}
          >
            عقب
          </button>
          <button
            type="button"
            className={facing === "front" ? "on" : ""}
            disabled={!canControl || controlBusy}
            onClick={() => onFacing?.("front")}
          >
            جلو
          </button>
        </div>
      </div>

      <div className="video-frame">
        <video
          ref={videoElRef}
          className="video-preview"
          playsInline
          autoPlay
          muted
        />
        {!watching ? (
          <div className="video-placeholder muted">پیش‌نمایش پس از شروع تماشا</div>
        ) : null}
      </div>

      {deviceError ? <p className="error small">{deviceError}</p> : null}
      {error ? <p className="error small">{error}</p> : null}
      {status && status !== "idle" ? (
        <p className="muted small" dir="ltr">
          {status}
        </p>
      ) : null}
    </article>
  );
}
