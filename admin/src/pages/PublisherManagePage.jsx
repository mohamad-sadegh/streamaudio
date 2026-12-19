import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Publishers } from "../api.js";
import ScheduleSetupModal from "../components/ScheduleSetupModal.jsx";
import SlotListenPanel from "../components/SlotListenPanel.jsx";
import VideoWatchPanel from "../components/VideoWatchPanel.jsx";

const MODE_LABELS = {
  idle: "آماده",
  streaming: "استریم",
  recording: "ضبط",
  both: "استریم+ضبط",
};

function modeLabel(mode) {
  return MODE_LABELS[mode] || mode || "آماده";
}

function isStreamingMode(mode) {
  return mode === "streaming" || mode === "both";
}

function scheduleSummary(publisher) {
  const rs = publisher?.recordingSchedule;
  const us = publisher?.uploadSchedule;
  const channelCount = Array.isArray(rs?.deviceIds) ? rs.deviceIds.length : 0;
  const record = rs?.enabled
    ? `ضبط ${rs.startTime || "—"}–${rs.endTime || "—"}${
        channelCount > 0 ? ` (${channelCount.toLocaleString("fa-IR")} کانال)` : ""
      }`
    : "ضبط خاموش";
  const upload = us?.enabled
    ? `آپلود ${us.uploadTime || "—"}`
    : "آپلود خاموش";
  return `${record} · ${upload}`;
}

function sameIdSet(a, b) {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((id, i) => id === right[i]);
}

/** Builtin mic → IN; externals → EX1, EX2, … (matches phone labels). */
function shortInputLabel(device, externalIndex) {
  const id = Number(device?.id);
  const type = Number(device?.type);
  // Android AudioDeviceInfo.TYPE_BUILTIN_MIC = 15; virtual default id = -1
  if (id === -1 || type === 15) return "IN";
  return `EX${externalIndex}`;
}

function withShortLabels(devices) {
  let externalIndex = 0;
  return (devices || []).map((device) => {
    const id = Number(device?.id);
    const type = Number(device?.type);
    const builtin = id === -1 || type === 15;
    if (builtin) {
      return { ...device, label: "IN" };
    }
    externalIndex += 1;
    return { ...device, label: `EX${externalIndex}` };
  });
}

export default function PublisherManagePage() {
  const { id } = useParams();
  const [publisher, setPublisher] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [noiseBusy, setNoiseBusy] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockDraft, setUnlockDraft] = useState("");
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [slotBusy, setSlotBusy] = useState(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const [mediaTab, setMediaTab] = useState("audio");
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const unlockRef = useRef(null);
  const syncingInputsRef = useRef(false);

  const refresh = useCallback(async () => {
    const data = await Publishers.get(id);
    setPublisher(data.publisher);
  }, [id]);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
    if (scheduleOpen) return undefined;
    const t = setInterval(() => {
      refresh().catch(() => {});
    }, 1000);
    return () => clearInterval(t);
  }, [refresh, scheduleOpen]);

  useEffect(() => {
    if (!publisher) return;
    setUnlockDraft(publisher.unlockExpression || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisher?.id]);

  useEffect(() => {
    if (!unlockOpen) return undefined;

    function onPointerDown(event) {
      if (unlockRef.current && !unlockRef.current.contains(event.target)) {
        setUnlockOpen(false);
      }
    }

    function onKeyDown(event) {
      if (event.key === "Escape") setUnlockOpen(false);
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [unlockOpen]);

  const available = useMemo(() => {
    const live = publisher?.availableInputs || [];
    if (live.length > 0) return withShortLabels(live);
    return withShortLabels(
      (publisher?.selectedInputs || []).map((s) => ({
        id: s.deviceId,
        label: s.label || `ورودی ${s.deviceId}`,
        type: s.label === "IN" || Number(s.deviceId) === -1 ? 15 : 0,
      })),
    );
  }, [publisher?.availableInputs, publisher?.selectedInputs]);

  const selected = publisher?.selectedInputs || [];
  const actualBySlot = useMemo(() => {
    const map = new Map();
    for (const item of publisher?.actualInputs || []) {
      map.set(item.slot, item);
    }
    return map;
  }, [publisher?.actualInputs]);

  const maxInputs = publisher?.maxInputs || 8;
  const noiseFilterLevel = Number(
    publisher?.noiseFilterLevel ?? (publisher?.noiseReduction === false ? 0 : 70),
  );

  const saveAllAvailableInputs = useCallback(
    async (devices, currentPublisher) => {
      if (!currentPublisher || syncingInputsRef.current) return;
      const nextIds = devices.slice(0, maxInputs).map((d) => d.id);
      if (nextIds.length === 0) return;
      const current = currentPublisher.selectedInputs || [];
      const currentIds = current.map((s) => s.deviceId);
      const labeled = withShortLabels(
        nextIds.map((deviceId) => {
          const device = devices.find((d) => d.id === deviceId);
          return {
            id: deviceId,
            type: device?.type ?? (Number(deviceId) === -1 ? 15 : 0),
            label: device?.label,
          };
        }),
      );
      const idsSame = sameIdSet(nextIds, currentIds);
      const labelsSame =
        idsSame &&
        nextIds.every((deviceId, index) => {
          const want = labeled[index]?.label;
          const prev = current.find((s) => s.deviceId === deviceId);
          return Boolean(prev) && prev.label === want;
        });
      if (idsSame && labelsSame) return;

      syncingInputsRef.current = true;
      setBusy(true);
      setError("");
      try {
        const prevByDevice = new Map(current.map((s) => [s.deviceId, s]));
        const inputs = nextIds.map((deviceId, index) => {
          const device = devices.find((d) => d.id === deviceId);
          const prev = prevByDevice.get(deviceId);
          const short = labeled[index]?.label || shortInputLabel(device || { id: deviceId }, index);
          return {
            deviceId,
            slot: index,
            label: short,
            desiredMode: prev?.desiredMode || "idle",
            gain: prev?.gain ?? 1,
            volume: prev?.volume ?? 1,
          };
        });
        const data = await Publishers.setInputs(id, inputs);
        setPublisher(data.publisher);
      } catch (err) {
        setError(err.message);
      } finally {
        setBusy(false);
        syncingInputsRef.current = false;
      }
    },
    [id, maxInputs],
  );

  useEffect(() => {
    if (!publisher) return;
    const live = publisher.availableInputs || [];
    if (live.length === 0) return;
    saveAllAvailableInputs(live, publisher).catch(() => {});
  }, [publisher, saveAllAvailableInputs]);

  async function setNoiseFilterLevel(level) {
    const next = Math.max(0, Math.min(100, Number(level) || 0));
    setNoiseBusy(true);
    setError("");
    try {
      const data = await Publishers.update(id, { noiseFilterLevel: next });
      setPublisher((prev) =>
        prev
          ? { ...prev, ...data.publisher, ...prevDetail(prev, data.publisher) }
          : data.publisher,
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setNoiseBusy(false);
    }
  }

  function onNoiseFilterChange(value) {
    setPublisher((prev) =>
      prev
        ? {
            ...prev,
            noiseFilterLevel: Number(value),
            noiseReduction: Number(value) > 0,
          }
        : prev,
    );
  }

  async function saveUnlockExpression(e) {
    e.preventDefault();
    const next = (unlockDraft || "").replace(/\s+/g, "").trim();
    if (!next) {
      setError("عبارت قفل خالی است");
      return;
    }
    setUnlockBusy(true);
    setError("");
    try {
      const data = await Publishers.update(id, { unlockExpression: next });
      setPublisher((prev) =>
        prev
          ? { ...prev, ...data.publisher, ...prevDetail(prev, data.publisher) }
          : data.publisher,
      );
      setUnlockDraft(data.publisher.unlockExpression || next);
      setUnlockOpen(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setUnlockBusy(false);
    }
  }

  function prevDetail(prev, next) {
    return {
      availableInputs: next.availableInputs ?? prev.availableInputs,
      actualInputs: next.actualInputs ?? prev.actualInputs,
      telemetry: next.telemetry ?? prev.telemetry,
      slotPaths: next.slotPaths ?? prev.slotPaths,
      recordingSchedule: next.recordingSchedule ?? prev.recordingSchedule,
      uploadSchedule: next.uploadSchedule ?? prev.uploadSchedule,
    };
  }

  async function setSlotMode(slot, mode) {
    setSlotBusy(`${slot}:${mode}`);
    setError("");
    try {
      const data = await Publishers.setInputDesiredMode(id, slot, mode);
      setPublisher(data.publisher);
    } catch (err) {
      setError(err.message);
    } finally {
      setSlotBusy(null);
    }
  }

  async function setVideo({ enabled, facing } = {}) {
    setVideoBusy(true);
    setError("");
    try {
      const data = await Publishers.setVideo(id, {
        enabled: enabled ?? Boolean(publisher?.desiredVideo),
        facing: facing ?? publisher?.videoFacing ?? "back",
      });
      setPublisher((prev) =>
        prev
          ? { ...prev, ...data.publisher, ...prevDetail(prev, data.publisher) }
          : data.publisher,
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setVideoBusy(false);
    }
  }

  if (!publisher && !error) {
    return (
      <main className="page manage-page">
        <div className="manage-loading">
          <div className="boot-pulse" />
          <p className="muted">در حال بارگذاری دستگاه…</p>
        </div>
      </main>
    );
  }

  if (!publisher) {
    return (
      <main className="page manage-page">
        <div className="manage-empty">
          <p className="error">{error || "ناشر پیدا نشد"}</p>
          <Link className="btn-link" to="/publishers">
            بازگشت به ناشران
          </Link>
        </div>
      </main>
    );
  }

  const scheduleActive =
    publisher.recordingSchedule?.enabled || publisher.uploadSchedule?.enabled;

  return (
    <main className="page manage-page">
      <header className="page-header manage-header">
        <h1>{publisher.label || publisher.username}</h1>
        <div className="manage-header-left">
          <section className="manage-badges" aria-label="وضعیت دستگاه">
            <article className="manage-badge">
              <span className="manage-badge-label">دستگاه</span>
              <strong className={publisher.deviceConnected ? "ok" : ""}>
                {publisher.deviceConnected ? "وصل" : "قطع"}
              </strong>
            </article>
            <article className="manage-badge">
              <span className="manage-badge-label">پنل</span>
              <strong>{modeLabel(publisher.desiredMode)}</strong>
            </article>
            <article className="manage-badge">
              <span className="manage-badge-label">گوشی</span>
              <strong>{modeLabel(publisher.actualMode)}</strong>
            </article>
            <button
              type="button"
              className="manage-badge manage-badge-btn"
              onClick={() => setScheduleOpen(true)}
              title="ویرایش زمان‌بندی"
            >
              <span className="manage-badge-label">زمان‌بندی</span>
              <strong>{scheduleActive ? "فعال" : "تنظیم نشده"}</strong>
              <span className="manage-badge-hint">{scheduleSummary(publisher)}</span>
            </button>
          </section>
          {!publisher.enabled ? <span className="tag warn">غیرفعال</span> : null}
          <div className="header-icon-group" ref={unlockRef}>
            <button
              type="button"
              className={`icon-btn lock-btn${unlockOpen ? " open" : ""}`}
              onClick={() => setUnlockOpen((open) => !open)}
              title="عبارت قفل ماشین‌حساب"
              aria-label="عبارت قفل ماشین‌حساب"
              aria-expanded={unlockOpen}
              aria-haspopup="dialog"
            >
              <span aria-hidden>🔒</span>
            </button>
            {unlockOpen ? (
              <div className="unlock-popup" role="dialog" aria-label="قفل ماشین‌حساب">
                <div className="unlock-popup-head">
                  <strong>قفل ماشین‌حساب</strong>
                  <p className="muted small">
                    عبارت را در اپ Calculator وارد کنید و = بزنید.
                  </p>
                </div>
                <code className="mono unlock-popup-value" dir="ltr">
                  {publisher.unlockExpression || "—"}
                </code>
                <form className="unlock-popup-form" onSubmit={saveUnlockExpression}>
                  <input
                    className="mono"
                    value={unlockDraft}
                    onChange={(e) => setUnlockDraft(e.target.value)}
                    placeholder="مثلاً 84+27"
                    disabled={unlockBusy}
                    dir="ltr"
                    aria-label="عبارت قفل"
                    autoFocus
                  />
                  <button type="submit" disabled={unlockBusy}>
                    {unlockBusy ? "…" : "ذخیره"}
                  </button>
                </form>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn cog-btn"
            onClick={() => setScheduleOpen(true)}
            title="تنظیمات ضبط و آپلود"
            aria-label="تنظیمات ضبط و آپلود"
          >
            <span aria-hidden>⚙</span>
          </button>
        </div>
      </header>

      {publisher.deviceLastError ? (
        <div className="manage-alert danger" role="alert">
          <strong>خطای دستگاه</strong>
          <p>{publisher.deviceLastError}</p>
        </div>
      ) : null}
      {error ? (
        <div className="manage-alert danger" role="alert">
          <strong>خطا</strong>
          <p>{error}</p>
        </div>
      ) : null}

      <div className="manage-media-tabs" role="tablist" aria-label="صدا و ویدیو">
        <button
          type="button"
          role="tab"
          id="manage-tab-audio"
          aria-selected={mediaTab === "audio"}
          aria-controls="manage-panel-audio"
          className={mediaTab === "audio" ? "on" : ""}
          onClick={() => setMediaTab("audio")}
        >
          Audio
          {selected.some((item) => isStreamingMode(item.desiredMode)) ? (
            <span className="tab-live" aria-hidden />
          ) : null}
        </button>
        <button
          type="button"
          role="tab"
          id="manage-tab-video"
          aria-selected={mediaTab === "video"}
          aria-controls="manage-panel-video"
          className={mediaTab === "video" ? "on" : ""}
          onClick={() => setMediaTab("video")}
        >
          Video
          {publisher.desiredVideo || publisher.actualVideo ? (
            <span className="tab-live" aria-hidden />
          ) : null}
        </button>
      </div>

      <div
        id="manage-panel-audio"
        role="tabpanel"
        aria-labelledby="manage-tab-audio"
        hidden={mediaTab !== "audio"}
      >
        {selected.length > 0 ? (
          <section className="slot-grid" aria-label="اسلات‌ها">
            {selected.map((item) => {
              const actual = actualBySlot.get(item.slot);
              const actualMode = actual?.mode || "idle";
              const controlBusy = slotBusy?.startsWith(`${item.slot}:`);
              const canStart = publisher.enabled && !controlBusy;
              const streamOn = isStreamingMode(item.desiredMode);
              const actualStream = isStreamingMode(actualMode);
              const recordingOn =
                item.desiredMode === "recording" || item.desiredMode === "both";
              const live = actualStream || streamOn;

              return (
                <article
                  key={item.slot}
                  className={`slot-card ${live ? "live" : ""}`}
                >
                  {actual?.error ? (
                    <p className="error small">{actual.error}</p>
                  ) : null}

                  <SlotListenPanel
                    publisherId={publisher.id}
                    slot={item.slot}
                    active={actualStream}
                    deviceError={actual?.error || ""}
                    gain={item.gain ?? 1}
                    volume={item.volume ?? 1}
                    noiseFilterLevel={noiseFilterLevel}
                    noiseBusy={noiseBusy}
                    onNoiseFilterChange={onNoiseFilterChange}
                    onNoiseFilterCommit={setNoiseFilterLevel}
                    telemetry={publisher.telemetry || []}
                    streamOn={streamOn}
                    recordingOn={recordingOn}
                    canStart={canStart}
                    controlBusy={Boolean(controlBusy)}
                    desiredIdle={item.desiredMode === "idle"}
                    onStream={() => {
                      // Toggle stream on this slot only; keep record if already on.
                      const next = streamOn
                        ? recordingOn
                          ? "recording"
                          : "idle"
                        : recordingOn
                          ? "both"
                          : "streaming";
                      setSlotMode(item.slot, next);
                    }}
                    onRecord={() => {
                      // Toggle record on this slot only; keep stream if already on.
                      const next = recordingOn
                        ? streamOn
                          ? "streaming"
                          : "idle"
                        : streamOn
                          ? "both"
                          : "recording";
                      setSlotMode(item.slot, next);
                    }}
                    onStop={() => setSlotMode(item.slot, "idle")}
                    renderHeader={({ listenButton }) => (
                      <div className="slot-card-head">
                        <div className="slot-card-title">
                          <span className={`dot ${live ? "on" : ""}`} />
                          <strong>{item.label || `EX${item.slot + 1}`}</strong>
                        </div>
                        <div className="slot-card-status">
                          <span className={`live-pill ${live ? "hot" : ""}`}>
                            {live ? "فعال" : "آماده"}
                          </span>
                          {listenButton}
                        </div>
                      </div>
                    )}
                  />
                </article>
              );
            })}
          </section>
        ) : (
          <section className="panel manage-empty-inline" aria-label="اسلات‌ها">
            <p className="muted">
              {!publisher.deviceConnected
                ? "در انتظار اتصال دستگاه… پس از وصل شدن، همه ورودی‌ها خودکار انتخاب می‌شوند."
                : available.length === 0
                  ? busy
                    ? "در حال آماده‌سازی ورودی‌ها…"
                    : "دستگاه وصل است — در انتظار لیست ورودی از گوشی…"
                  : busy
                    ? "در حال انتخاب خودکار ورودی‌ها…"
                    : "در حال آماده‌سازی اسلات‌ها…"}
            </p>
          </section>
        )}
      </div>

      <div
        id="manage-panel-video"
        role="tabpanel"
        aria-labelledby="manage-tab-video"
        hidden={mediaTab !== "video"}
      >
        {publisher.videoLastError ? (
          <div className="manage-alert danger" role="alert">
            <strong>خطای ویدیو</strong>
            <p>{publisher.videoLastError}</p>
          </div>
        ) : null}

        <section className="video-section" aria-label="ویدیو">
          <VideoWatchPanel
            publisherId={publisher.id}
            active={Boolean(publisher.actualVideo)}
            deviceError={publisher.videoLastError || ""}
            facing={publisher.videoFacing || "back"}
            canControl={Boolean(publisher.enabled) && !videoBusy}
            controlBusy={videoBusy}
            desiredOn={Boolean(publisher.desiredVideo)}
            onStart={() => setVideo({ enabled: true })}
            onStop={() => setVideo({ enabled: false })}
            onFacing={(nextFacing) =>
              setVideo({
                enabled: Boolean(publisher.desiredVideo),
                facing: nextFacing,
              })
            }
          />
        </section>
      </div>

      <ScheduleSetupModal
        open={scheduleOpen}
        publisherId={publisher.id}
        publisher={publisher}
        onClose={() => setScheduleOpen(false)}
        onSaved={(next) => setPublisher(next)}
      />
    </main>
  );
}
