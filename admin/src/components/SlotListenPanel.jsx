import { useEffect, useRef, useState } from "react";
import { Publishers } from "../api.js";
import { createEqGraph, loadEqGains } from "../eqGraph.js";
import { startWhep } from "../whep.js";
import AudioVisualizer from "./AudioVisualizer.jsx";
import EqualizerPanel from "./EqualizerPanel.jsx";
import NetworkPlot from "./NetworkPlot.jsx";

/** Base delay after WHEP drop while the slot is still actually streaming. */
const RECONNECT_MS = 2500;
const RECONNECT_MAX_MS = 30000;
const SAVE_DEBOUNCE_MS = 300;

function clampGain(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(4, Math.max(0, n));
}

function clampVolume(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(1, Math.max(0, n));
}

function friendlyWhepError(err) {
  const raw = String(err?.message || err || "");
  if (/no stream is available/i.test(raw) || /\(404\).*no stream/i.test(raw)) {
    return "استریم روی سرور هنوز آماده نیست — منتظر انتشار گوشی…";
  }
  if (/404/.test(raw)) {
    return "مسیر استریم پیدا نشد (۴۰۴). وضعیت واقعی اسلات را در پنل بررسی کنید.";
  }
  return raw || "اتصال برقرار نشد";
}

function isNoStreamError(err) {
  const raw = String(err?.message || err || "");
  return /no stream is available/i.test(raw) || /\(404\)/.test(raw);
}

function noiseLabel(level) {
  if (level <= 0) return "خاموش";
  if (level < 30) return "ملایم";
  if (level < 55) return "متوسط";
  if (level < 80) return "قوی";
  return "حداکثر";
}

export default function SlotListenPanel({
  publisherId,
  slot,
  active,
  deviceError = "",
  gain: gainProp = 1,
  volume: volumeProp = 1,
  noiseFilterLevel = 70,
  noiseBusy = false,
  onNoiseFilterChange,
  onNoiseFilterCommit,
  telemetry = [],
  streamOn = false,
  recordingOn = false,
  canStart = false,
  controlBusy = false,
  desiredIdle = true,
  onStream,
  onRecord,
  onStop,
  renderHeader,
}) {
  const [stream, setStream] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [wantListen, setWantListen] = useState(false);
  const [gain, setGain] = useState(() => clampGain(gainProp));
  const [volume, setVolume] = useState(() => clampVolume(volumeProp));
  const [analyser, setAnalyser] = useState(null);
  const [eqGraphKey, setEqGraphKey] = useState(0);
  const sessionRef = useRef(null);
  const audioElRef = useRef(null);
  const reconnectTimer = useRef(null);
  const connectingRef = useRef(false);
  const attemptRef = useRef(0);
  const audioCtxRef = useRef(null);
  const sourceRef = useRef(null);
  const gainNodeRef = useRef(null);
  const volumeNodeRef = useRef(null);
  const analyserRef = useRef(null);
  const eqRef = useRef(null);
  const saveTimerRef = useRef(null);
  const levelsDirtyRef = useRef(false);
  const levelsRef = useRef({ gain: clampGain(gainProp), volume: clampVolume(volumeProp) });

  function clearReconnect() {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = null;
    }
  }

  function teardownGraph() {
    try {
      eqRef.current?.dispose();
    } catch {
      /* ignore */
    }
    eqRef.current = null;
    try {
      analyserRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    analyserRef.current = null;
    setAnalyser(null);
    try {
      sourceRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    sourceRef.current = null;
    try {
      gainNodeRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    gainNodeRef.current = null;
    try {
      volumeNodeRef.current?.disconnect();
    } catch {
      /* ignore */
    }
    volumeNodeRef.current = null;
  }

  function applyLevelsToGraph() {
    const { gain: g, volume: v } = levelsRef.current;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = g;
    }
    if (volumeNodeRef.current) {
      volumeNodeRef.current.gain.value = v;
    }
  }

  async function ensureAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AC();
    }
    if (audioCtxRef.current.state === "suspended") {
      await audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }

  async function wirePlayback(mediaStream) {
    teardownGraph();
    const ctx = await ensureAudioContext();
    if (!ctx || !mediaStream) return;

    const source = ctx.createMediaStreamSource(mediaStream);
    const gainNode = ctx.createGain();
    const volumeNode = ctx.createGain();
    const analyserNode = ctx.createAnalyser();
    analyserNode.fftSize = 256;
    analyserNode.smoothingTimeConstant = 0.75;

    gainNode.gain.value = levelsRef.current.gain;
    volumeNode.gain.value = levelsRef.current.volume;

    // source → EQ → gain → volume → destination (+ analyser tap after EQ/gain)
    const eq = createEqGraph(ctx, source, gainNode, loadEqGains());
    gainNode.connect(volumeNode);
    volumeNode.connect(ctx.destination);
    volumeNode.connect(analyserNode);

    sourceRef.current = source;
    gainNodeRef.current = gainNode;
    volumeNodeRef.current = volumeNode;
    analyserRef.current = analyserNode;
    eqRef.current = eq;
    setAnalyser(analyserNode);
    setEqGraphKey((k) => k + 1);

    // Keep element for autoplay unlock; mute to avoid double audio with Web Audio.
    if (audioElRef.current) {
      audioElRef.current.srcObject = mediaStream;
      audioElRef.current.muted = true;
      audioElRef.current.volume = 0;
      audioElRef.current.play().catch(() => {});
    }
  }

  async function stopSession() {
    clearReconnect();
    connectingRef.current = false;
    attemptRef.current = 0;
    teardownGraph();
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
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      teardownGraph();
      sessionRef.current?.stop();
      sessionRef.current = null;
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== "closed") {
        ctx.close().catch(() => {});
      }
    };
  }, []);

  // Sync from server when props change — never overwrite in-progress local edits,
  // and keep dirty until polled props catch up to what we saved.
  useEffect(() => {
    const nextGain = clampGain(gainProp);
    const nextVolume = clampVolume(volumeProp);
    if (levelsDirtyRef.current) {
      const { gain: g, volume: v } = levelsRef.current;
      if (
        Math.abs(nextGain - g) < 0.001 &&
        Math.abs(nextVolume - v) < 0.001
      ) {
        levelsDirtyRef.current = false;
      }
      return;
    }
    setGain((prev) => (Math.abs(prev - nextGain) < 0.001 ? prev : nextGain));
    setVolume((prev) =>
      Math.abs(prev - nextVolume) < 0.001 ? prev : nextVolume,
    );
    levelsRef.current = { gain: nextGain, volume: nextVolume };
    applyLevelsToGraph();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gainProp, volumeProp]);

  useEffect(() => {
    if (!active) {
      setWantListen(false);
      stopSession().then(() => setStatus("idle"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    if (deviceError && wantListen) {
      clearReconnect();
      setError(deviceError);
      setStatus("idle");
    }
  }, [deviceError, wantListen]);

  useEffect(() => {
    if (!wantListen || !active || deviceError) return undefined;

    let cancelled = false;

    async function connect() {
      if (cancelled || connectingRef.current) return;
      connectingRef.current = true;
      setError("");
      setStatus("connecting");
      try {
        await sessionRef.current?.stop();
        sessionRef.current = null;
        teardownGraph();
        setStream(null);

        const tokenData = await Publishers.listenToken(publisherId, slot);
        if (cancelled) return;
        const session = await startWhep({
          whepUrl: tokenData.whepUrl,
          authorization: tokenData.authorization,
          onTrack: (mediaStream) => {
            if (cancelled) return;
            setStream(mediaStream);
            wirePlayback(mediaStream).catch(() => {});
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
        // Keep trying only while phone still reports an actual live stream.
        scheduleReconnect({ noStream: isNoStreamError(err) });
      } finally {
        connectingRef.current = false;
      }
    }

    function scheduleReconnect({ noStream = false } = {}) {
      clearReconnect();
      if (!wantListen || !active || cancelled || deviceError) return;
      attemptRef.current += 1;
      const exp = Math.min(
        RECONNECT_MAX_MS,
        RECONNECT_MS * 2 ** Math.min(attemptRef.current - 1, 4),
      );
      // 404 "no stream" usually means publish never landed — back off harder.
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
  }, [wantListen, active, publisherId, slot, deviceError]);

  function scheduleSave(nextGain, nextVolume) {
    levelsDirtyRef.current = true;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      Publishers.setInputListenLevels(publisherId, slot, {
        gain: nextGain,
        volume: nextVolume,
      })
        .then(() => {
          // Stay dirty until parent poll reflects these values (avoids snap-back).
          levelsDirtyRef.current = true;
          levelsRef.current = { gain: nextGain, volume: nextVolume };
        })
        .catch((err) => {
          levelsDirtyRef.current = false;
          setError(err.message || "ذخیره سطح صوت ناموفق بود");
        });
    }, SAVE_DEBOUNCE_MS);
  }

  function onGainChange(event) {
    const next = clampGain(event.target.value);
    setGain(next);
    levelsRef.current = { ...levelsRef.current, gain: next };
    applyLevelsToGraph();
    scheduleSave(next, levelsRef.current.volume);
  }

  function onVolumeChange(event) {
    const next = clampVolume(event.target.value);
    setVolume(next);
    levelsRef.current = { ...levelsRef.current, volume: next };
    applyLevelsToGraph();
    scheduleSave(levelsRef.current.gain, next);
  }

  async function startListening() {
    if (!active || deviceError) return;
    await ensureAudioContext();
    setWantListen(true);
  }

  async function stopListening() {
    setWantListen(false);
    await stopSession();
    setStatus("idle");
    setError("");
  }

  const live = status === "connected" || status === "connecting";
  const eqEnabled = Boolean(stream && analyser);
  const listenBlockedReason = deviceError
    ? deviceError
    : !active
      ? "گوش دادن وقتی فعال است که وضعیت واقعی اسلات استریم باشد"
      : undefined;

  const slotTelemetry = Array.isArray(telemetry)
    ? telemetry.filter((point) => Number(point.slot ?? 0) === Number(slot))
    : [];

  const listenButton =
    active || streamOn ? (
      <button
        type="button"
        className={`slot-listen-toggle${wantListen ? " listening" : ""}${live ? " hot" : ""}`}
        onClick={wantListen ? stopListening : startListening}
        disabled={!wantListen && (!active || Boolean(deviceError))}
        title={
          wantListen
            ? "توقف گوش دادن"
            : listenBlockedReason || "شروع گوش دادن"
        }
        aria-label={wantListen ? "توقف گوش دادن" : "شروع گوش دادن"}
      >
        <span aria-hidden>{wantListen ? "⏹" : "▶"}</span>
      </button>
    ) : null;

  return (
    <>
      {typeof renderHeader === "function"
        ? renderHeader({ listenButton })
        : null}
      <div className={`slot-listen ${live ? "hot" : ""}`}>
      <audio ref={audioElRef} autoPlay playsInline muted />
      <EqualizerPanel
        eqRef={eqRef}
        enabled={eqEnabled}
        graphKey={eqGraphKey}
        controls={
          <div className="slot-actions">
            <button
              type="button"
              className={streamOn ? "slot-btn active" : "slot-btn"}
              disabled={!canStart || controlBusy}
              onClick={onStream}
              title={streamOn ? "توقف استریم این اسلات" : "شروع استریم این اسلات"}
            >
              استریم
            </button>
            <button
              type="button"
              className={recordingOn ? "slot-btn active" : "slot-btn"}
              disabled={!canStart || controlBusy}
              onClick={onRecord}
              title={recordingOn ? "توقف ضبط این اسلات" : "شروع ضبط این اسلات"}
            >
              ضبط دستی
            </button>
            <button
              type="button"
              className="slot-btn stop"
              disabled={controlBusy || desiredIdle}
              onClick={onStop}
              title="توقف استریم و ضبط این اسلات"
            >
              توقف
            </button>
          </div>
        }
        network={
          <NetworkPlot telemetry={slotTelemetry} height={28} compact />
        }
        visualizer={
          <AudioVisualizer
            stream={null}
            analyser={analyser}
            active={Boolean(analyser)}
            compact
          />
        }
      />
      <div className="slot-listen-levels">
        <label className="slot-level">
          <span className="slot-level-label">
            گین <span className="mono">{gain.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min="0"
            max="4"
            step="0.01"
            value={gain}
            onChange={onGainChange}
          />
        </label>
        <label className="slot-level">
          <span className="slot-level-label">
            ولوم <span className="mono">{volume.toFixed(2)}</span>
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={volume}
            onChange={onVolumeChange}
          />
        </label>
        <label className="slot-level">
          <span className="slot-level-label">
            نویز{" "}
            <span className="mono" title={noiseLabel(Number(noiseFilterLevel) || 0)}>
              {Number(noiseFilterLevel) || 0}
            </span>
          </span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            disabled={noiseBusy || !onNoiseFilterChange}
            value={Number(noiseFilterLevel) || 0}
            onChange={(e) => onNoiseFilterChange?.(Number(e.target.value))}
            onMouseUp={(e) => onNoiseFilterCommit?.(e.currentTarget.value)}
            onTouchEnd={(e) => onNoiseFilterCommit?.(e.currentTarget.value)}
            onKeyUp={(e) => {
              if (
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight" ||
                e.key === "Home" ||
                e.key === "End"
              ) {
                onNoiseFilterCommit?.(e.currentTarget.value);
              }
            }}
          />
        </label>
      </div>
      {deviceError ? <p className="error small">{deviceError}</p> : null}
      {!deviceError && error ? <p className="error small">{error}</p> : null}
    </div>
    </>
  );
}
