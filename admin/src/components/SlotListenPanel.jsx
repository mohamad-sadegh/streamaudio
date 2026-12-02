import { useEffect, useRef, useState } from "react";
import { Publishers } from "../api.js";
import { startWhep } from "../whep.js";
import AudioVisualizer from "./AudioVisualizer.jsx";

/** Auto-reconnect delay after WHEP drop while the slot is still streaming. */
const RECONNECT_MS = 2500;

export default function SlotListenPanel({ publisherId, slot, label, active }) {
  const [stream, setStream] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [wantListen, setWantListen] = useState(false);
  const sessionRef = useRef(null);
  const audioElRef = useRef(null);
  const reconnectTimer = useRef(null);
  const connectingRef = useRef(false);

  function clearReconnect() {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }

  async function stopSession() {
    clearReconnect();
    connectingRef.current = false;
    await sessionRef.current?.stop();
    sessionRef.current = null;
    setStream(null);
    if (audioElRef.current) {
      audioElRef.current.srcObject = null;
    }
  }

  useEffect(() => {
    return () => {
      clearReconnect();
      sessionRef.current?.stop();
      sessionRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) {
      setWantListen(false);
      stopSession().then(() => setStatus("idle"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (!wantListen || !active) return undefined;

    let cancelled = false;

    async function connect() {
      if (cancelled || connectingRef.current) return;
      connectingRef.current = true;
      setError("");
      setStatus("connecting");
      try {
        await sessionRef.current?.stop();
        sessionRef.current = null;
        setStream(null);

        const tokenData = await Publishers.listenToken(publisherId, slot);
        if (cancelled) return;
        const session = await startWhep({
          whepUrl: tokenData.whepUrl,
          authorization: tokenData.authorization,
          onTrack: (mediaStream) => {
            if (cancelled) return;
            setStream(mediaStream);
            if (audioElRef.current) {
              audioElRef.current.srcObject = mediaStream;
              audioElRef.current.play().catch(() => {});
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
        setStatus("connected");
        setError("");
      } catch (err) {
        if (cancelled) return;
        setStatus("idle");
        setError(err.message || "اتصال برقرار نشد");
        scheduleReconnect();
      } finally {
        connectingRef.current = false;
      }
    }

    function scheduleReconnect() {
      clearReconnect();
      if (!wantListen || !active || cancelled) return;
      reconnectTimer.current = setTimeout(() => {
        connect().catch(() => {});
      }, RECONNECT_MS);
    }

    connect().catch(() => {});

    return () => {
      cancelled = true;
      clearReconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantListen, active, publisherId, slot]);

  async function startListening() {
    if (!active) return;
    setWantListen(true);
  }

  async function stopListening() {
    setWantListen(false);
    await stopSession();
    setStatus("idle");
    setError("");
  }

  const live = status === "connected" || status === "connecting";

  return (
    <div className={`slot-listen ${live ? "hot" : ""}`}>
      <div className="slot-listen-head">
        <strong>
          گوش دادن · اسلات {slot}
          {label ? ` · ${label}` : ""}
        </strong>
        <span className={`live-pill ${live ? "hot" : ""}`}>
          {live ? "زنده" : "آماده"}
        </span>
      </div>
      <AudioVisualizer stream={stream} active={Boolean(stream)} compact />
      <audio ref={audioElRef} autoPlay playsInline />
      <div className="slot-listen-actions">
        {!wantListen ? (
          <button type="button" className="ghost" onClick={startListening} disabled={!active}>
            شروع گوش دادن
          </button>
        ) : (
          <button type="button" className="danger" onClick={stopListening}>
            توقف گوش دادن
          </button>
        )}
      </div>
      {error ? <p className="error small">{error}</p> : null}
    </div>
  );
}
