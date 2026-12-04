import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Publishers } from "../api.js";
import NetworkPlot from "../components/NetworkPlot.jsx";
import SlotListenPanel from "../components/SlotListenPanel.jsx";

const MODE_LABELS = {
  idle: "آماده",
  streaming: "استریم",
  recording: "ضبط",
  both: "استریم+ضبط",
};

const SETUP_STEPS = [
  { id: 1, title: "ثبت گوشی", hint: "اتصال و ورودی" },
  { id: 2, title: "زمان‌بندی ضبط", hint: "ضبط محلی" },
  { id: 3, title: "زمان‌بندی آپلود", hint: "ارسال به سرور" },
];

const OPS_TABS = [
  { id: "live", label: "استریم زنده" },
  { id: "files", label: "فایل‌ها" },
  { id: "advanced", label: "پیشرفته" },
];

function modeLabel(mode) {
  return MODE_LABELS[mode] || mode || "آماده";
}

function isStreamingMode(mode) {
  return mode === "streaming" || mode === "both";
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWhen(value) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString("fa-IR");
  } catch {
    return value;
  }
}

function todayIso() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

export default function PublisherManagePage() {
  const { id } = useParams();
  const [publisher, setPublisher] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [noiseBusy, setNoiseBusy] = useState(false);
  const [slotBusy, setSlotBusy] = useState(null);
  const [draftDeviceIds, setDraftDeviceIds] = useState([]);
  const [setupStep, setSetupStep] = useState(1);
  const [setupOpen, setSetupOpen] = useState(true);
  const [opsTab, setOpsTab] = useState("live");
  const [files, setFiles] = useState([]);
  const [filesError, setFilesError] = useState("");
  const [filesBusy, setFilesBusy] = useState(false);

  const [recordForm, setRecordForm] = useState({
    enabled: false,
    startTime: "16:00",
    endTime: "18:00",
    splitMinutes: 30,
  });
  const [uploadForm, setUploadForm] = useState({
    enabled: false,
    uploadTime: "00:00",
    syncFromDate: todayIso(),
  });

  const refresh = useCallback(async () => {
    const data = await Publishers.get(id);
    setPublisher(data.publisher);
  }, [id]);

  const refreshFiles = useCallback(async () => {
    const data = await Publishers.listFiles(id);
    setFiles(data.files || []);
  }, [id]);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
    const t = setInterval(() => {
      refresh().catch(() => {});
    }, 1000);
    return () => clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (opsTab !== "files") return;
    refreshFiles().catch((err) => setFilesError(err.message));
    const t = setInterval(() => {
      refreshFiles().catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [opsTab, refreshFiles]);

  useEffect(() => {
    if (!publisher) return;
    setDraftDeviceIds((publisher.selectedInputs || []).map((s) => s.deviceId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisher?.id]);

  useEffect(() => {
    if (!publisher) return;
    const selectedIds = (publisher.selectedInputs || []).map((s) => s.deviceId);
    if (selectedIds.length === 0) return;
    setDraftDeviceIds((prev) => (prev.length === 0 ? selectedIds : prev));
  }, [publisher, publisher?.selectedInputs]);

  useEffect(() => {
    if (!publisher) return;
    const rs = publisher.recordingSchedule || {};
    setRecordForm({
      enabled: Boolean(rs.enabled),
      startTime: rs.startTime || "16:00",
      endTime: rs.endTime || "18:00",
      splitMinutes: Number(rs.splitMinutes) || 30,
    });
    const us = publisher.uploadSchedule || {};
    setUploadForm({
      enabled: Boolean(us.enabled),
      uploadTime: us.uploadTime || "00:00",
      syncFromDate: us.syncFromDate || todayIso(),
    });
  }, [publisher?.id, publisher?.recordingSchedule, publisher?.uploadSchedule]);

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
  const actualBySlot = useMemo(() => {
    const map = new Map();
    for (const item of publisher?.actualInputs || []) {
      map.set(item.slot, item);
    }
    return map;
  }, [publisher?.actualInputs]);

  const maxInputs = publisher?.maxInputs || 8;

  const step1Done = Boolean(
    publisher?.deviceConnected && (publisher?.selectedInputs || []).length > 0,
  );
  const step2Done = Boolean(publisher?.recordingSchedule?.enabled);
  const step3Done = Boolean(publisher?.uploadSchedule?.enabled);
  const setupComplete = step1Done && step2Done && step3Done;
  const setupProgress =
    (Number(step1Done) + Number(step2Done) + Number(step3Done)) / 3;

  useEffect(() => {
    if (!publisher?.id) return;
    setSetupOpen(!setupComplete);
    if (!step1Done) setSetupStep(1);
    else if (!step2Done) setSetupStep(2);
    else if (!step3Done) setSetupStep(3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publisher?.id]);

  async function saveInputs(nextIds) {
    setBusy(true);
    setError("");
    try {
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
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleDevice(deviceId) {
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

  async function applyDraft() {
    await saveInputs(draftDeviceIds);
  }

  async function setNoiseReduction(enabled) {
    setNoiseBusy(true);
    setError("");
    try {
      const data = await Publishers.update(id, { noiseReduction: enabled });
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

  async function saveRecordingSchedule(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await Publishers.setRecordingSchedule(id, {
        ...recordForm,
        splitMinutes: Number(recordForm.splitMinutes) || 30,
      });
      setPublisher(data.publisher);
      setSetupStep(3);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveUploadSchedule(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await Publishers.setUploadSchedule(id, uploadForm);
      setPublisher(data.publisher);
      setSetupOpen(false);
      setOpsTab("files");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeFile(fileId) {
    if (!confirm("این فایل حذف شود؟")) return;
    setFilesBusy(true);
    setFilesError("");
    try {
      await Publishers.deleteFile(id, fileId);
      await refreshFiles();
    } catch (err) {
      setFilesError(err.message);
    } finally {
      setFilesBusy(false);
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

  const streamingSlots = selected.filter((item) => {
    const actual = actualBySlot.get(item.slot);
    return (
      isStreamingMode(item.desiredMode) ||
      isStreamingMode(actual?.mode)
    );
  }).length;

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

      <section className="manage-stats" aria-label="وضعیت دستگاه">
        <article className="manage-stat">
          <p className="metric-label">دستگاه</p>
          <p className={`manage-stat-value ${publisher.deviceConnected ? "ok" : ""}`}>
            {publisher.deviceConnected ? "وصل" : "قطع"}
          </p>
          <p className="metric-hint">سرویس کنترل</p>
        </article>
        <article className="manage-stat">
          <p className="metric-label">حالت مطلوب</p>
          <p className="manage-stat-value">{modeLabel(publisher.desiredMode)}</p>
          <p className="metric-hint">از پنل</p>
        </article>
        <article className="manage-stat">
          <p className="metric-label">حالت واقعی</p>
          <p className="manage-stat-value">{modeLabel(publisher.actualMode)}</p>
          <p className="metric-hint">گزارش گوشی</p>
        </article>
        <article className="manage-stat">
          <p className="metric-label">ورودی‌ها</p>
          <p className="manage-stat-value">
            {selected.length.toLocaleString("fa-IR")}
            <span className="manage-stat-sub">
              {" "}
              / {maxInputs.toLocaleString("fa-IR")}
            </span>
          </p>
          <p className="metric-hint">
            {streamingSlots > 0
              ? `${streamingSlots.toLocaleString("fa-IR")} در حال استریم`
              : "بدون استریم فعال"}
          </p>
        </article>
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

      <section className={`manage-setup ${setupOpen ? "open" : "collapsed"}`}>
        <button
          type="button"
          className="manage-setup-toggle"
          onClick={() => setSetupOpen((v) => !v)}
          aria-expanded={setupOpen}
        >
          <div>
            <h2>راه‌اندازی گوشی</h2>
            <p className="muted small">
              {setupComplete
                ? "همه مراحل انجام شده — برای ویرایش باز کنید"
                : `پیشرفت ${Math.round(setupProgress * 100)}٪`}
            </p>
          </div>
          <div className="manage-setup-toggle-meta">
            <div className="manage-progress" aria-hidden>
              <span style={{ width: `${setupProgress * 100}%` }} />
            </div>
            <span className="manage-setup-chevron">{setupOpen ? "▾" : "◂"}</span>
          </div>
        </button>

        {setupOpen ? (
          <div className="manage-setup-body">
            <nav className="setup-steps" aria-label="مراحل راه‌اندازی">
              {SETUP_STEPS.map((step) => {
                const done =
                  (step.id === 1 && step1Done) ||
                  (step.id === 2 && step2Done) ||
                  (step.id === 3 && step3Done);
                return (
                  <button
                    key={step.id}
                    type="button"
                    className={`setup-step ${setupStep === step.id ? "active" : ""} ${done ? "done" : ""}`}
                    onClick={() => setSetupStep(step.id)}
                  >
                    <span className="setup-step-num">
                      {done && setupStep !== step.id ? "✓" : step.id}
                    </span>
                    <span className="setup-step-text">
                      <span>{step.title}</span>
                      <span className="setup-step-hint">{step.hint}</span>
                    </span>
                  </button>
                );
              })}
            </nav>

            {setupStep === 1 ? (
              <div className="manage-section">
                <div className="manage-section-head">
                  <div>
                    <h3>ثبت و اتصال گوشی</h3>
                    <p className="muted small">
                      اپ را نصب کنید، QR ناشر را اسکن کنید، سپس ورودی میکروفون را انتخاب و
                      ذخیره کنید.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy || !draftDirty}
                    onClick={applyDraft}
                  >
                    {busy ? "در حال ذخیره…" : "ذخیره انتخاب"}
                  </button>
                </div>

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
                  <div className={`setup-check ${selected.length > 0 ? "ok" : ""}`}>
                    <span>{selected.length > 0 ? "✓" : "۲"}</span>
                    <p>
                      {selected.length > 0
                        ? `${selected.length.toLocaleString("fa-IR")} ورودی ذخیره شده`
                        : "ورودی‌ها را انتخاب کنید"}
                    </p>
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
                            onChange={() => toggleDevice(device.id)}
                          />
                          <span>{device.label || `دستگاه ${device.id}`}</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <div className="manage-footer-actions">
                  <button
                    type="button"
                    disabled={!step1Done}
                    onClick={() => setSetupStep(2)}
                  >
                    ادامه به زمان‌بندی ضبط
                  </button>
                </div>
              </div>
            ) : null}

            {setupStep === 2 ? (
              <div className="manage-section">
                <h3>زمان‌بندی ضبط محلی</h3>
                <p className="muted small">
                  در این بازه گوشی فایل‌های AAC (.m4a) می‌سازد و هر{" "}
                  {recordForm.splitMinutes || 30} دقیقه یک فایل جدا ذخیره می‌کند.
                </p>
                <form className="schedule-form" onSubmit={saveRecordingSchedule}>
                  <label className={`switch ${recordForm.enabled ? "on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={recordForm.enabled}
                      onChange={(e) =>
                        setRecordForm((f) => ({ ...f, enabled: e.target.checked }))
                      }
                    />
                    <span className="switch-track" aria-hidden="true" />
                    <span className="switch-label">فعال‌سازی ضبط زمان‌بندی‌شده</span>
                  </label>
                  <div className="schedule-grid">
                    <label>
                      شروع روزانه
                      <input
                        type="time"
                        required
                        value={recordForm.startTime}
                        onChange={(e) =>
                          setRecordForm((f) => ({
                            ...f,
                            startTime: e.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      پایان روزانه
                      <input
                        type="time"
                        required
                        value={recordForm.endTime}
                        onChange={(e) =>
                          setRecordForm((f) => ({ ...f, endTime: e.target.value }))
                        }
                      />
                    </label>
                    <label>
                      تقسیم فایل (دقیقه)
                      <input
                        type="number"
                        min={1}
                        max={180}
                        required
                        value={recordForm.splitMinutes}
                        onChange={(e) =>
                          setRecordForm((f) => ({
                            ...f,
                            splitMinutes: e.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>
                  <div className="manage-footer-actions">
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => setSetupStep(1)}
                    >
                      بازگشت
                    </button>
                    <button type="submit" disabled={busy}>
                      ذخیره و ادامه
                    </button>
                  </div>
                </form>
              </div>
            ) : null}

            {setupStep === 3 ? (
              <div className="manage-section">
                <h3>زمان‌بندی ارسال به سرور</h3>
                <p className="muted small">
                  هر روز در ساعت مشخص، فقط فایل‌های جدید از تاریخ همگام‌سازی (ZIP) به سرور
                  فرستاده می‌شوند.
                </p>
                <form className="schedule-form" onSubmit={saveUploadSchedule}>
                  <label className={`switch ${uploadForm.enabled ? "on" : ""}`}>
                    <input
                      type="checkbox"
                      checked={uploadForm.enabled}
                      onChange={(e) =>
                        setUploadForm((f) => ({
                          ...f,
                          enabled: e.target.checked,
                        }))
                      }
                    />
                    <span className="switch-track" aria-hidden="true" />
                    <span className="switch-label">فعال‌سازی آپلود خودکار</span>
                  </label>
                  <div className="schedule-grid">
                    <label>
                      ساعت آپلود روزانه
                      <input
                        type="time"
                        required
                        value={uploadForm.uploadTime}
                        onChange={(e) =>
                          setUploadForm((f) => ({
                            ...f,
                            uploadTime: e.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      همگام از تاریخ
                      <input
                        type="date"
                        required
                        value={uploadForm.syncFromDate}
                        onChange={(e) =>
                          setUploadForm((f) => ({
                            ...f,
                            syncFromDate: e.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>
                  <div className="manage-footer-actions">
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => setSetupStep(2)}
                    >
                      بازگشت
                    </button>
                    <button type="submit" disabled={busy}>
                      ذخیره زمان‌بندی آپلود
                    </button>
                  </div>
                </form>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="panel manage-ops">
        <div className="ops-tabs" role="tablist" aria-label="عملیات">
          {OPS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={opsTab === tab.id}
              className={opsTab === tab.id ? "active" : ""}
              onClick={() => setOpsTab(tab.id)}
            >
              {tab.label}
              {tab.id === "live" && streamingSlots > 0 ? (
                <span className="ops-tab-badge">
                  {streamingSlots.toLocaleString("fa-IR")}
                </span>
              ) : null}
              {tab.id === "files" && files.length > 0 && opsTab === "files" ? (
                <span className="ops-tab-badge muted-badge">
                  {files.length.toLocaleString("fa-IR")}
                </span>
              ) : null}
            </button>
          ))}
        </div>

        {opsTab === "live" ? (
          <div className="manage-section">
            <div className="manage-section-head">
              <div>
                <h2>کنترل استریم</h2>
                <p className="muted small">
                  استریم زنده و ضبط زمان‌بندی‌شده می‌توانند هم‌زمان اجرا شوند. ضبط اصلی از
                  زمان‌بندی است؛ ضبط دستی اختیاری است.
                </p>
              </div>
            </div>

            {selected.length === 0 ? (
              <div className="manage-empty-inline">
                <p className="muted">ابتدا در راه‌اندازی، ورودی‌ها را انتخاب و ذخیره کنید.</p>
                <button type="button" className="ghost" onClick={() => {
                  setSetupOpen(true);
                  setSetupStep(1);
                }}>
                  باز کردن راه‌اندازی
                </button>
              </div>
            ) : (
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
                        active={actualStream || streamOn}
                        gain={item.gain ?? 1}
                        volume={item.volume ?? 1}
                      />
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {opsTab === "files" ? (
          <div className="manage-section">
            <div className="manage-section-head">
              <div>
                <h2>فایل‌های آپلود‌شده</h2>
                <p className="muted small">
                  فایل‌های همگام‌شده از گوشی را دانلود یا حذف کنید.
                </p>
              </div>
              <button
                type="button"
                className="ghost"
                disabled={filesBusy}
                onClick={() =>
                  refreshFiles().catch((err) => setFilesError(err.message))
                }
              >
                نوسازی
              </button>
            </div>
            {filesError ? <p className="error">{filesError}</p> : null}
            {files.length === 0 ? (
              <div className="manage-empty-inline">
                <p className="muted">هنوز فایلی آپلود نشده است.</p>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="overview-table manage-files-table">
                  <thead>
                    <tr>
                      <th>نام فایل</th>
                      <th>حجم</th>
                      <th>بازه</th>
                      <th>آپلود</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((f) => (
                      <tr key={f.id}>
                        <td className="mono small">{f.filename}</td>
                        <td>{formatBytes(f.sizeBytes)}</td>
                        <td className="small muted">
                          {formatWhen(f.startedAt)} → {formatWhen(f.endedAt)}
                        </td>
                        <td className="small muted">{formatWhen(f.uploadedAt)}</td>
                        <td>
                          <div className="row-actions">
                            <a
                              className="button ghost"
                              href={Publishers.downloadFileUrl(id, f.id)}
                              download={f.filename}
                            >
                              دانلود
                            </a>
                            <button
                              type="button"
                              className="danger"
                              disabled={filesBusy}
                              onClick={() => removeFile(f.id)}
                            >
                              حذف
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}

        {opsTab === "advanced" ? (
          <div className="manage-advanced">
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
                    فیلتر کاهش نویز روی استریم زنده. تغییر آن استریم فعال را از نو وصل
                    می‌کند.
                  </p>
                </div>
                <label
                  className={`switch ${publisher.noiseReduction !== false ? "on" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={publisher.noiseReduction !== false}
                    disabled={noiseBusy}
                    onChange={(e) => setNoiseReduction(e.target.checked)}
                  />
                  <span className="switch-track" aria-hidden="true" />
                  <span className="switch-label">کاهش نویز</span>
                </label>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}
