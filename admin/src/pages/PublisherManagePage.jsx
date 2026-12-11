import { useCallback, useEffect, useMemo, useState } from "react";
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
  const [slotBusy, setSlotBusy] = useState(null);
  const [draftDeviceIds, setDraftDeviceIds] = useState([]);
  const [scheduleOpen, setScheduleOpen] = useState(false);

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

  function noiseFilterLabel(level) {
    if (level <= 0) return "خاموش";
    if (level < 30) return "ملایم";
    if (level < 55) return "متوسط";
    if (level < 80) return "قوی";
    return "حداکثر";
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

  async function setAllMode(mode) {
    setBusy(true);
    setError("");
    try {
      const data = await Publishers.setDesiredMode(id, mode);
      setPublisher(data.publisher);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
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
          <p className="manage-back">
            <Link to="/publishers">← ناشران</Link>
          </p>
          <h1>{publisher.label || publisher.username}</h1>
          <p className="mono muted small manage-path">{publisher.streamPath}</p>
        </div>
        <div className="page-header-actions">
          <span className="status-pill">
            <span className={`dot ${publisher.online ? "on" : ""}`} />
            {publisher.online ? "زنده روی مدیا" : "آفلاین"}
          </span>
          {!publisher.enabled ? <span className="tag warn">غیرفعال</span> : null}
          <button
            type="button"
            className="icon-btn cog-btn"
            onClick={() => setScheduleOpen(true)}
            title="تنظیمات ضبط و آپلود"
            aria-label="تنظیمات ضبط و آپلود"
          >
            <span aria-hidden>⚙</span>
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy || !publisher.enabled || selected.length === 0}
            onClick={() => setAllMode("streaming")}
          >
            استریم همه
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy || selected.length === 0}
            onClick={() => setAllMode("idle")}
          >
            توقف همه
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

      <section className="panel manage-ops">
        <div className="manage-advanced">
          <div className="manage-section">
            <div className="manage-section-head">
              <div>
                <h2>استریم زنده</h2>
                <p className="muted small">
                  {needsInitialInputs
                    ? "برای شروع، حداقل یک ورودی را انتخاب و ذخیره کنید."
                    : "با دکمه‌ها ورودی‌ها را انتخاب یا حذف کنید. استریم و ضبط زمان‌بندی‌شده می‌توانند هم‌زمان باشند."}
                </p>
              </div>
            </div>

            {needsInitialInputs ? (
              <div className="input-setup">
                <div className="setup-checklist">
                  <div
                    className={`setup-check ${publisher.deviceConnected ? "ok" : ""}`}
                  >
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
                      برای دیدن ورودی‌ها، گوشی باید به کنترل وصل باشد. پس از اسکن QR، این
                      صفحه را باز نگه دارید.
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
              <>
                <div className="input-toggles">
                  <div className="input-toggles-head">
                    <h3>ورودی‌ها</h3>
                    <p className="muted small">
                      برای افزودن یا حذف، روی دکمه بزنید — فوراً اعمال می‌شود.
                    </p>
                  </div>
                  {!publisher.deviceConnected && available.length === 0 ? (
                    <p className="muted small">دستگاه قطع است — ورودی‌های ذخیره‌شده نمایش داده می‌شوند.</p>
                  ) : null}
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
                </div>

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
                        />
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {!needsInitialInputs ? (
            <>
              <div className="manage-section">
                <h2>وضعیت شبکه</h2>
                <p className="muted small">نرخ ارسال زنده از گوشی</p>
                <NetworkPlot telemetry={publisher.telemetry || []} />
              </div>

              <div className="manage-section">
                <div className="manage-section-head">
                  <div>
                    <h2>صدا</h2>
                    <p className="muted small">
                      فیلتر کاهش نویز با رگولاتور شدت روی استریم زنده. تغییر آن استریم
                      فعال را از نو وصل می‌کند.
                    </p>
                  </div>
                </div>
                <div className="noise-regulator">
                  <div className="noise-regulator-meta">
                    <span className="noise-regulator-label">شدت فیلتر</span>
                    <span className="noise-regulator-value" dir="ltr">
                      {noiseFilterLabel(
                        Number(
                          publisher.noiseFilterLevel ??
                            (publisher.noiseReduction === false ? 0 : 70),
                        ),
                      )}{" "}
                      ·{" "}
                      {Number(
                        publisher.noiseFilterLevel ??
                          (publisher.noiseReduction === false ? 0 : 70),
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    className="noise-regulator-slider"
                    min={0}
                    max={100}
                    step={1}
                    disabled={noiseBusy}
                    value={Number(
                      publisher.noiseFilterLevel ??
                        (publisher.noiseReduction === false ? 0 : 70),
                    )}
                    onChange={(e) =>
                      setPublisher((prev) =>
                        prev
                          ? {
                              ...prev,
                              noiseFilterLevel: Number(e.target.value),
                              noiseReduction: Number(e.target.value) > 0,
                            }
                          : prev,
                      )
                    }
                    onMouseUp={(e) => setNoiseFilterLevel(e.currentTarget.value)}
                    onTouchEnd={(e) => setNoiseFilterLevel(e.currentTarget.value)}
                    onKeyUp={(e) => {
                      if (
                        e.key === "ArrowLeft" ||
                        e.key === "ArrowRight" ||
                        e.key === "Home" ||
                        e.key === "End"
                      ) {
                        setNoiseFilterLevel(e.currentTarget.value);
                      }
                    }}
                  />
                  <div className="noise-regulator-scale" aria-hidden="true">
                    <span>خاموش</span>
                    <span>ملایم</span>
                    <span>قوی</span>
                    <span>حداکثر</span>
                  </div>
                </div>
              </div>

              <div className="manage-section unlock-secret-panel">
                <div className="unlock-secret-head">
                  <div>
                    <h2>عبارت قفل ماشین‌حساب</h2>
                    <p className="muted small">
                      این عبارت را در اپ Calculator وارد کنید و = بزنید تا پنل باز شود.
                    </p>
                  </div>
                  <code className="mono unlock-secret-value" dir="ltr">
                    {publisher.unlockExpression || "—"}
                  </code>
                </div>
                <form className="create-form" onSubmit={saveUnlockExpression}>
                  <input
                    className="mono"
                    value={unlockDraft}
                    onChange={(e) => setUnlockDraft(e.target.value)}
                    placeholder="مثلاً 84+27"
                    disabled={unlockBusy}
                    dir="ltr"
                    aria-label="عبارت قفل"
                  />
                  <button type="submit" disabled={unlockBusy}>
                    ذخیره عبارت
                  </button>
                </form>
              </div>
            </>
          ) : null}
        </div>
      </section>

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
