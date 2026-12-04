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
  { id: 1, title: "ثبت گوشی" },
  { id: 2, title: "زمان‌بندی ضبط" },
  { id: 3, title: "زمان‌بندی آپلود" },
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
      <main className="page">
        <p className="muted">در حال بارگذاری…</p>
      </main>
    );
  }

  if (!publisher) {
    return (
      <main className="page">
        <p className="error">{error || "ناشر پیدا نشد"}</p>
        <Link to="/publishers">بازگشت</Link>
      </main>
    );
  }

  const draftDirty =
    JSON.stringify([...draftDeviceIds].sort()) !==
    JSON.stringify((selected || []).map((s) => s.deviceId).sort());

  return (
    <main className="page manage-page">
      <header className="page-header">
        <div>
          <p className="muted small" style={{ margin: "0 0 0.35rem" }}>
            <Link to="/publishers">← ناشران</Link>
          </p>
          <h1>{publisher.label || publisher.username}</h1>
          <p className="mono muted small" style={{ margin: "0.25rem 0 0" }}>
            {publisher.streamPath}
          </p>
        </div>
        <div className="page-header-actions">
          <span className="status-pill">
            <span className={`dot ${publisher.online ? "on" : ""}`} />
            {publisher.online ? "زنده" : "آفلاین"}
          </span>
          <span className={`tag ${publisher.deviceConnected ? "ok" : ""}`}>
            {publisher.deviceConnected ? "دستگاه وصل" : "دستگاه قطع"}
          </span>
          <span className="tag">مطلوب: {modeLabel(publisher.desiredMode)}</span>
          <span className="tag">واقعی: {modeLabel(publisher.actualMode)}</span>
          {!publisher.enabled ? <span className="tag warn">غیرفعال</span> : null}
        </div>
      </header>

      <section className="panel">
        {publisher.deviceLastError ? (
          <p className="error small">{publisher.deviceLastError}</p>
        ) : null}
        {error ? <p className="error">{error}</p> : null}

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
                <span className="setup-step-num">{step.id}</span>
                <span>{step.title}</span>
              </button>
            );
          })}
        </nav>

        {setupStep === 1 ? (
          <div className="manage-section">
            <div className="manage-section-head">
              <div>
                <h2>گام ۱ — ثبت و اتصال گوشی</h2>
                <p className="muted small">
                  اپ را روی گوشی نصب کنید، QR ایجاد‌شده در لیست ناشران را اسکن کنید، سپس
                  ورودی میکروفون را اینجا انتخاب و ذخیره کنید.
                </p>
              </div>
              <button
                type="button"
                disabled={busy || !draftDirty}
                onClick={applyDraft}
              >
                ذخیره انتخاب
              </button>
            </div>

            <div className="setup-checklist">
              <p className={publisher.deviceConnected ? "ok-text" : "muted"}>
                {publisher.deviceConnected
                  ? "✓ دستگاه به کنترل وصل است"
                  : "○ در انتظار اتصال دستگاه…"}
              </p>
              <p className={selected.length > 0 ? "ok-text" : "muted"}>
                {selected.length > 0
                  ? `✓ ${selected.length} ورودی ذخیره شده`
                  : "○ ورودی‌ها را انتخاب کنید"}
              </p>
            </div>

            {!publisher.deviceConnected && available.length === 0 ? (
              <p className="muted">
                برای دیدن ورودی‌ها، گوشی باید به کنترل وصل باشد. پس از اسکن QR، این صفحه را
                باز نگه دارید.
              </p>
            ) : available.length === 0 ? (
              <p className="muted">دستگاه وصل است — در انتظار لیست ورودی از گوشی…</p>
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

            <div className="row-actions" style={{ marginTop: "1rem" }}>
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
            <h2>گام ۲ — زمان‌بندی ضبط محلی</h2>
            <p className="muted small">
              در این بازه گوشی روی دستگاه فایل‌های AAC (.m4a) می‌سازد و هر{" "}
              {recordForm.splitMinutes || 30} دقیقه یک فایل جدا با نام مناسب ذخیره می‌کند.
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
                      setRecordForm((f) => ({ ...f, startTime: e.target.value }))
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
              <div className="row-actions">
                <button type="button" className="ghost" onClick={() => setSetupStep(1)}>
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
            <h2>گام ۳ — زمان‌بندی ارسال به سرور</h2>
            <p className="muted small">
              هر روز در ساعت مشخص، فقط فایل‌های جدید از تاریخ همگام‌سازی (به‌صورت ZIP) به
              سرور فرستاده می‌شوند.
            </p>
            <form className="schedule-form" onSubmit={saveUploadSchedule}>
              <label className={`switch ${uploadForm.enabled ? "on" : ""}`}>
                <input
                  type="checkbox"
                  checked={uploadForm.enabled}
                  onChange={(e) =>
                    setUploadForm((f) => ({ ...f, enabled: e.target.checked }))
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
                      setUploadForm((f) => ({ ...f, uploadTime: e.target.value }))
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
              <div className="row-actions">
                <button type="button" className="ghost" onClick={() => setSetupStep(2)}>
                  بازگشت
                </button>
                <button type="submit" disabled={busy}>
                  ذخیره زمان‌بندی آپلود
                </button>
              </div>
            </form>
          </div>
        ) : null}

        <div className="ops-tabs">
          <button
            type="button"
            className={opsTab === "live" ? "active" : ""}
            onClick={() => setOpsTab("live")}
          >
            استریم زنده
          </button>
          <button
            type="button"
            className={opsTab === "files" ? "active" : ""}
            onClick={() => setOpsTab("files")}
          >
            فایل‌های ذخیره‌شده
          </button>
          <button
            type="button"
            className={opsTab === "advanced" ? "active" : ""}
            onClick={() => setOpsTab("advanced")}
          >
            پیشرفته
          </button>
        </div>

        {opsTab === "live" ? (
          <div className="manage-section">
            <div className="manage-section-head">
              <div>
                <h2>کنترل استریم</h2>
                <p className="muted small">
                  استریم زنده و ضبط زمان‌بندی‌شده می‌توانند هم‌زمان اجرا شوند. دکمه ضبط
                  دستی اختیاری است؛ ضبط اصلی از زمان‌بندی است.
                </p>
              </div>
              <div className="row-actions">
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
            </div>

            {selected.length === 0 ? (
              <p className="muted">ابتدا در گام ۱ ورودی‌ها را انتخاب و ذخیره کنید.</p>
            ) : (
              <div className="slot-grid">
                {selected.map((item) => {
                  const actual = actualBySlot.get(item.slot);
                  const actualMode = actual?.mode || "idle";
                  const controlBusy = slotBusy?.startsWith(`${item.slot}:`);
                  const canStart = publisher.enabled && !controlBusy;
                  const streamOn = isStreamingMode(item.desiredMode);
                  const actualStream = isStreamingMode(actualMode);
                  return (
                    <article key={item.slot} className="slot-card">
                      <div className="slot-card-head">
                        <strong>
                          اسلات {item.slot} · {item.label || item.deviceId}
                        </strong>
                        <span className="tag">
                          مطلوب: {modeLabel(item.desiredMode)}
                        </span>
                        <span className="tag">واقعی: {modeLabel(actualMode)}</span>
                      </div>
                      {actual?.error ? (
                        <p className="error small">{actual.error}</p>
                      ) : null}
                      <div className="row-actions">
                        <button
                          type="button"
                          className="ghost"
                          disabled={!canStart || streamOn}
                          onClick={() => setSlotMode(item.slot, "streaming")}
                        >
                          استریم
                        </button>
                        <button
                          type="button"
                          className="ghost"
                          disabled={
                            !canStart ||
                            item.desiredMode === "recording" ||
                            item.desiredMode === "both"
                          }
                          onClick={() => setSlotMode(item.slot, "recording")}
                        >
                          ضبط دستی
                        </button>
                        <button
                          type="button"
                          className="ghost"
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
              <p className="muted">هنوز فایلی آپلود نشده است.</p>
            ) : (
              <div className="table-wrap">
                <table>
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
                          {f.startedAt || "—"} → {f.endedAt || "—"}
                        </td>
                        <td className="small muted">{f.uploadedAt || "—"}</td>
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
          </>
        ) : null}
      </section>
    </main>
  );
}
