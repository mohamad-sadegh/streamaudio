import { useEffect, useRef, useState } from "react";
import { Publishers } from "../api.js";
import { todayTehranIso } from "../formatDate.js";
import JalaliDateInput from "./JalaliDateInput.jsx";

function fromPublisher(publisher) {
  const rs = publisher?.recordingSchedule || {};
  const us = publisher?.uploadSchedule || {};
  return {
    record: {
      enabled: Boolean(rs.enabled),
      startTime: rs.startTime || "16:00",
      endTime: rs.endTime || "18:00",
      splitMinutes: Number(rs.splitMinutes) || 30,
    },
    upload: {
      enabled: Boolean(us.enabled),
      uploadTime: us.uploadTime || "00:00",
      syncFromDate: us.syncFromDate || todayTehranIso(),
    },
  };
}

/**
 * 2-step modal: recording schedule → upload schedule.
 * Wall-clock times are Asia/Tehran; sync date picked in Jalali, stored as Gregorian ISO.
 */
export default function ScheduleSetupModal({
  open,
  publisherId,
  publisher,
  title = "تنظیمات ضبط و آپلود",
  onClose,
  onSaved,
}) {
  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recordForm, setRecordForm] = useState(fromPublisher(null).record);
  const [uploadForm, setUploadForm] = useState(fromPublisher(null).upload);
  const wasOpenRef = useRef(false);

  // Seed forms only when the modal opens — not on every publisher poll refresh.
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    const next = fromPublisher(publisher);
    setRecordForm(next.record);
    setUploadForm(next.upload);
    setStep(1);
    setError("");
    setBusy(false);
  }, [open, publisher]);

  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) {
      if (e.key === "Escape" && !busy) onClose?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open || !publisherId) return null;

  async function saveRecord(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await Publishers.setRecordingSchedule(publisherId, {
        ...recordForm,
        splitMinutes: Number(recordForm.splitMinutes) || 30,
      });
      onSaved?.(data.publisher);
      setStep(2);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveUpload(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await Publishers.setUploadSchedule(publisherId, uploadForm);
      onSaved?.(data.publisher);
      onClose?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function backdropClick(e) {
    if (e.target === e.currentTarget && !busy) onClose?.();
  }

  return (
    <div className="modal-backdrop" onClick={backdropClick} role="presentation">
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-modal-title"
      >
        <header className="modal-header">
          <div>
            <h2 id="schedule-modal-title">{title}</h2>
            <p className="muted small">
              گام {step.toLocaleString("fa-IR")} از ۲ —{" "}
              {step === 1 ? "زمان‌بندی ضبط محلی" : "زمان‌بندی آپلود"}
              {" · "}ساعت تهران
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="بستن"
          >
            ×
          </button>
        </header>

        <div className="modal-steps" aria-hidden>
          <span className={`modal-step-dot ${step >= 1 ? "on" : ""}`} />
          <span className={`modal-step-line ${step >= 2 ? "on" : ""}`} />
          <span className={`modal-step-dot ${step >= 2 ? "on" : ""}`} />
        </div>

        {error ? <p className="error modal-error">{error}</p> : null}

        {step === 1 ? (
          <form className="schedule-form modal-body" onSubmit={saveRecord}>
            <p className="muted small">
              در این بازه (به وقت تهران) گوشی فایل‌های AAC (.m4a) می‌سازد و هر{" "}
              {recordForm.splitMinutes || 30} دقیقه یک فایل جدا ذخیره می‌کند.
            </p>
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
                شروع روزانه (تهران)
                <input
                  type="time"
                  className="tehran-time-input"
                  lang="en-GB"
                  dir="ltr"
                  required
                  value={recordForm.startTime}
                  onChange={(e) =>
                    setRecordForm((f) => ({ ...f, startTime: e.target.value }))
                  }
                />
              </label>
              <label>
                پایان روزانه (تهران)
                <input
                  type="time"
                  className="tehran-time-input"
                  lang="en-GB"
                  dir="ltr"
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
            <div className="modal-actions">
              <button type="button" className="ghost" onClick={onClose} disabled={busy}>
                بعداً
              </button>
              <button type="submit" disabled={busy}>
                {busy ? "در حال ذخیره…" : "ذخیره و ادامه"}
              </button>
            </div>
          </form>
        ) : (
          <form className="schedule-form modal-body" onSubmit={saveUpload}>
            <p className="muted small">
              هر روز در ساعت مشخص (تهران)، فقط فایل‌های جدید از تاریخ همگام‌سازی (ZIP) به
              سرور فرستاده می‌شوند. تاریخ را از تقویم شمسی انتخاب کنید.
            </p>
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
                ساعت آپلود روزانه (تهران)
                <input
                  type="time"
                  className="tehran-time-input"
                  lang="en-GB"
                  dir="ltr"
                  required
                  value={uploadForm.uploadTime}
                  onChange={(e) =>
                    setUploadForm((f) => ({ ...f, uploadTime: e.target.value }))
                  }
                />
              </label>
              <label>
                همگام از تاریخ (شمسی)
                <JalaliDateInput
                  required
                  value={uploadForm.syncFromDate}
                  onChange={(syncFromDate) =>
                    setUploadForm((f) => ({ ...f, syncFromDate }))
                  }
                />
              </label>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="ghost"
                onClick={() => setStep(1)}
                disabled={busy}
              >
                بازگشت
              </button>
              <button type="submit" disabled={busy}>
                {busy ? "در حال ذخیره…" : "ذخیره و پایان"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
