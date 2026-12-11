import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Publishers } from "../api.js";
import NetworkPlot from "../components/NetworkPlot.jsx";
import ScheduleSetupModal from "../components/ScheduleSetupModal.jsx";
import SlotListenPanel from "../components/SlotListenPanel.jsx";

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
  const record = rs?.enabled
    ? `ضبط ${rs.startTime || "—"}–${rs.endTime || "—"}`
    : "ضبط خاموش";
  const upload = us?.enabled
    ? `آپلود ${us.uploadTime || "—"}`
    : "آپلود خاموش";
  return `${record} · ${upload}`;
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
  const [draftDeviceIds, setDraftDeviceIds] = useState([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [networkOpen, setNetworkOpen] = useState(false);
  const unlockRef = useRef(null);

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
    setDraftDeviceIds((publisher.selectedInputs || []).map((s) => s.deviceId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisher?.id]);

  useEffect(() => {
    if (!publisher) return;
    setUnlockDraft(publisher.unlockExpression || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisher?.id]);

  useEffect(() => {
    if (!publisher) return;
    const selectedIds = (publisher.selectedInputs || []).map((s) => s.deviceId);
    if (selectedIds.length === 0) return;
    setDraftDeviceIds((prev) => (prev.length === 0 ? selectedIds : prev));
  }, [publisher, publisher?.selectedInputs]);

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
    if (live.length > 0) return live;
    return (publisher?.selectedInputs || []).map((s) => ({
      id: s.deviceId,
      label: s.label || `ورودی ${s.deviceId}`,
      type: 0,
    }));
  }, [publisher?.availableInputs, publisher?.selectedInputs]);
  const selected = publisher?.selectedInputs || [];
  const needsInitialInputs = selected.length === 0;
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

  async function saveInputs(nextIds, { promptSchedule = false } = {}) {
    setBusy(true);
    setError("");
    try {
      const hadNoInputs = (publisher?.selectedInputs || []).length === 0;
      const prevByDevice = new Map(
        (publisher?.selectedInputs || []).map((s) => [s.deviceId, s]),
      );
      const inputs = nextIds.slice(0, maxInputs).map((deviceId, index) => {
        const device = available.find((d) => d.id === deviceId);
        const prev = prevByDevice.get(deviceId);
        return {
          deviceId,
          slot: prev?.slot ?? index,
          label: device?.label || prev?.label || `ورودی ${deviceId}`,
          desiredMode: prev?.desiredMode || "idle",
          gain: prev?.gain ?? 1,
          volume: prev?.volume ?? 1,
        };
      });
      inputs.forEach((item, index) => {
        item.slot = index;
      });
      const data = await Publishers.setInputs(id, inputs);
      setPublisher(data.publisher);
      setDraftDeviceIds(inputs.map((i) => i.deviceId));

      const schedulesUnset =
        !data.publisher?.recordingSchedule?.enabled &&
        !data.publisher?.uploadSchedule?.enabled;
      if (promptSchedule && hadNoInputs && inputs.length > 0 && schedulesUnset) {
        setScheduleOpen(true);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleDraftDevice(deviceId) {
    setDraftDeviceIds((prev) => {
      if (prev.includes(deviceId)) {
        return prev.filter((x) => x !== deviceId);
      }
      if (prev.length >= maxInputs) {
        setError(`حداکثر ${maxInputs} ورودی`);
        return prev;
      }
      setError("");
      return [...prev, deviceId];
    });
  }

  async function toggleSavedInput(deviceId) {
    if (busy) return;
    const current = (publisher?.selectedInputs || []).map((s) => s.deviceId);
    let next;
    if (current.includes(deviceId)) {
      next = current.filter((x) => x !== deviceId);
    } else {
      if (current.length >= maxInputs) {
        setError(`حداکثر ${maxInputs} ورودی`);
        return;
      }
      next = [...current, deviceId];
    }
    await saveInputs(next);
  }

  async function applyDraft() {
    if (draftDeviceIds.length === 0) {
      setError("حداقل یک ورودی را انتخاب کنید");
      return;
    }
    await saveInputs(draftDeviceIds, { promptSchedule: true });
  }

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

  const draftDirty =
    JSON.stringify([...draftDeviceIds].sort()) !==
    JSON.stringify((selected || []).map((s) => s.deviceId).sort());

  const scheduleActive =
    publisher.recordingSchedule?.enabled || publisher.uploadSchedule?.enabled;

  return (
    <main className="page manage-page">
      <header className="page-header">
        <div>
          <h1>{publisher.label || publisher.username}</h1>
          <p className="mono muted small manage-path">{publisher.streamPath}</p>
        </div>
        <div className="page-header-actions">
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

      <section className="panel manage-inputs-card" aria-label="ورودی‌ها">
        {needsInitialInputs ? (
          <div className="input-setup">
            <div className="setup-checklist">
              <div className={`setup-check ${publisher.deviceConnected ? "ok" : ""}`}>
                <span>{publisher.deviceConnected ? "✓" : "۱"}</span>
                <p>
                  {publisher.deviceConnected
                    ? "دستگاه به کنترل وصل است"
                    : "در انتظار اتصال دستگاه…"}
                </p>
              </div>
              <div className="setup-check">
                <span>۲</span>
                <p>ورودی‌ها را انتخاب کنید</p>
              </div>
            </div>

            {!publisher.deviceConnected && available.length === 0 ? (
              <div className="manage-empty-inline">
                <p className="muted">
                  برای دیدن ورودی‌ها، گوشی باید به کنترل وصل باشد. پس از اسکن QR، این صفحه
                  را باز نگه دارید.
                </p>
              </div>
            ) : available.length === 0 ? (
              <div className="manage-empty-inline">
                <p className="muted">دستگاه وصل است — در انتظار لیست ورودی از گوشی…</p>
              </div>
            ) : (
              <>
                <div className="input-grid">
                  {available.map((device) => {
                    const checked = draftDeviceIds.includes(device.id);
                    return (
                      <label
                        key={device.id}
                        className={`input-chip ${checked ? "on" : ""}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={
                            busy ||
                            (!checked && draftDeviceIds.length >= maxInputs) ||
                            !publisher.deviceConnected
                          }
                          onChange={() => toggleDraftDevice(device.id)}
                        />
                        <span>{device.label || `دستگاه ${device.id}`}</span>
                      </label>
                    );
                  })}
                </div>
                <div className="manage-footer-actions">
                  <button
                    type="button"
                    disabled={busy || !draftDirty || draftDeviceIds.length === 0}
                    onClick={applyDraft}
                  >
                    {busy ? "در حال ذخیره…" : "ذخیره ورودی‌ها و ادامه"}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="input-toggle-row">
            {available.map((device) => {
              const on = selected.some((s) => s.deviceId === device.id);
              return (
                <button
                  key={device.id}
                  type="button"
                  className={`input-toggle-btn${on ? " on" : ""}`}
                  disabled={
                    busy ||
                    (!on && selected.length >= maxInputs) ||
                    (!publisher.deviceConnected && !on)
                  }
                  onClick={() => toggleSavedInput(device.id)}
                  aria-pressed={on}
                >
                  <span className="input-toggle-mark" aria-hidden>
                    {on ? "✓" : "+"}
                  </span>
                  {device.label || `دستگاه ${device.id}`}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {!needsInitialInputs ? (
        <section className="panel manage-ops">
          <div className="slot-grid">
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
                  <div className="slot-card-head">
                    <div className="slot-card-title">
                      <span className={`dot ${live ? "on" : ""}`} />
                      <div>
                        <strong>
                          اسلات {item.slot} · {item.label || item.deviceId}
                        </strong>
                        <p className="muted small slot-card-modes">
                          مطلوب {modeLabel(item.desiredMode)} · واقعی{" "}
                          {modeLabel(actualMode)}
                        </p>
                      </div>
                    </div>
                    <span className={`live-pill ${live ? "hot" : ""}`}>
                      {live ? "فعال" : "آماده"}
                    </span>
                  </div>

                  {actual?.error ? (
                    <p className="error small">{actual.error}</p>
                  ) : null}

                  <div className="slot-actions">
                    <button
                      type="button"
                      className={streamOn ? "slot-btn active" : "slot-btn"}
                      disabled={!canStart || streamOn}
                      onClick={() => setSlotMode(item.slot, "streaming")}
                    >
                      استریم
                    </button>
                    <button
                      type="button"
                      className={recordingOn ? "slot-btn active" : "slot-btn"}
                      disabled={!canStart || recordingOn}
                      onClick={() => setSlotMode(item.slot, "recording")}
                    >
                      ضبط دستی
                    </button>
                    <button
                      type="button"
                      className="slot-btn stop"
                      disabled={controlBusy || item.desiredMode === "idle"}
                      onClick={() => setSlotMode(item.slot, "idle")}
                    >
                      توقف
                    </button>
                  </div>

                  <SlotListenPanel
                    publisherId={publisher.id}
                    slot={item.slot}
                    label={item.label}
                    active={actualStream}
                    deviceError={actual?.error || ""}
                    gain={item.gain ?? 1}
                    volume={item.volume ?? 1}
                    noiseFilterLevel={noiseFilterLevel}
                    noiseBusy={noiseBusy}
                    onNoiseFilterChange={onNoiseFilterChange}
                    onNoiseFilterCommit={setNoiseFilterLevel}
                  />
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      <details
        className="manage-accordion"
        open={networkOpen}
        onToggle={(e) => setNetworkOpen(e.currentTarget.open)}
      >
        <summary>وضعیت شبکه</summary>
        <div className="manage-accordion-body">
          <p className="muted small">نرخ ارسال زنده از گوشی</p>
          <NetworkPlot telemetry={publisher.telemetry || []} height={90} />
        </div>
      </details>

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
