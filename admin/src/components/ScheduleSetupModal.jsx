import { useEffect, useMemo, useRef, useState } from "react";
import { Publishers } from "../api.js";
import { todayTehranIso } from "../formatDate.js";
import JalaliDateInput from "./JalaliDateInput.jsx";
import TehranTimeInput from "./TehranTimeInput.jsx";

function channelOptions(publisher) {
  const selected = publisher?.selectedInputs || [];
  if (selected.length > 0) {
    return selected.map((item) => ({
      deviceId: Number(item.deviceId),
      label: item.label || `ورودی ${item.deviceId}`,
      slot: item.slot,
    }));
  }
  return (publisher?.availableInputs || []).map((device, index) => ({
    deviceId: Number(device.id),
    label: device.label || `ورودی ${device.id}`,
    slot: index,
  }));
}

function normalizeDeviceIds(raw, fallbackIds) {
  const list = Array.isArray(raw)
    ? raw.map((id) => Number(id)).filter((id) => Number.isFinite(id))
    : [];
  if (list.length > 0) return [...new Set(list)];
  return fallbackIds;
}

function fromPublisher(publisher) {
  const rs = publisher?.recordingSchedule || {};
  const us = publisher?.uploadSchedule || {};
  const channels = channelOptions(publisher);
  const allIds = channels.map((c) => c.deviceId);
  return {
    record: {
      enabled: Boolean(rs.enabled),
      startTime: rs.startTime || "16:00",
      endTime: rs.endTime || "18:00",
      splitMinutes: Number(rs.splitMinutes) || 30,
      deviceIds: normalizeDeviceIds(rs.deviceIds, allIds),
    },
    upload: {
      enabled: Boolean(us.enabled),
      uploadTime: us.uploadTime || "00:00",
      syncFromDate: us.syncFromDate || todayTehranIso(),
    },
  };
}

/**
 * Single modal: recording schedule (with channel pick) + upload schedule.
 * Wall-clock times are Asia/Tehran; sync date picked in Jalali, stored as Gregorian ISO.
 */
export default function ScheduleSetupModal({
  open,
  publisherId,
  publisher,
  title = "زمان‌بندی ضبط و آپلود",
  onClose,
  onSaved,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recordForm, setRecordForm] = useState(fromPublisher(null).record);
  const [uploadForm, setUploadForm] = useState(fromPublisher(null).upload);
  const wasOpenRef = useRef(false);

  const channels = useMemo(() => channelOptions(publisher), [publisher]);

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

  function toggleDevice(deviceId) {
    setRecordForm((f) => {
      const has = f.deviceIds.includes(deviceId);
      const deviceIds = has
        ? f.deviceIds.filter((id) => id !== deviceId)
        : [...f.deviceIds, deviceId];
      return { ...f, deviceIds };
    });
  }

  function onToggleRecording(enabled) {
    setRecordForm((f) => {
      const deviceIds =
        enabled && f.deviceIds.length === 0
          ? channels.map((c) => c.deviceId)
          : f.deviceIds;
      return { ...f, enabled, deviceIds };
    });
    if (enabled) {
      setUploadForm((f) =>
        f.enabled
          ? f
          : {
              ...f,
              enabled: true,
              uploadTime: recordForm.endTime || f.uploadTime,
            },
      );
    }
  }

  async function saveAll(e) {
    e.preventDefault();
    if (recordForm.enabled && recordForm.deviceIds.length === 0) {
      setError("حداقل یک کانال برای ضبط انتخاب کنید");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const recordBody = {
        enabled: recordForm.enabled,
        startTime: recordForm.startTime,
        endTime: recordForm.endTime,
        splitMinutes: Number(recordForm.splitMinutes) || 30,
        deviceIds: recordForm.deviceIds,
      };
      const recData = await Publishers.setRecordingSchedule(publisherId, recordBody);
      onSaved?.(recData.publisher);
      const upData = await Publishers.setUploadSchedule(publisherId, uploadForm);
      onSaved?.(upData.publisher);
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
        className="modal-dialog schedule-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-modal-title"
      >
        <header className="modal-header">
          <div>
            <h2 id="schedule-modal-title">{title}</h2>
            <p className="muted small">ساعت تهران · ضبط محلی و آپلود خودکار</p>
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

        {error ? <p className="error modal-error">{error}</p> : null}

        <form className="schedule-form modal-body" onSubmit={saveAll}>
          <section className="schedule-section" aria-labelledby="schedule-record-heading">
            <div className="schedule-section-head">
              <h3 id="schedule-record-heading">ضبط زمان‌بندی‌شده</h3>
              <label className={`switch ${recordForm.enabled ? "on" : ""}`}>
                <input
                  type="checkbox"
                  checked={recordForm.enabled}
                  onChange={(e) => onToggleRecording(e.target.checked)}
                />
                <span className="switch-track" aria-hidden="true" />
                <span className="switch-label">فعال</span>
              </label>
            </div>
            <p className="muted small">
              در این بازه گوشی فایل‌های AAC (.m4a) می‌سازد و هر{" "}
              {recordForm.splitMinutes || 30} دقیقه یک فایل جدا ذخیره می‌کند.
            </p>
            <div className="schedule-grid">
              <label>
                شروع روزانه
                <TehranTimeInput
                  required
                  value={recordForm.startTime}
                  onChange={(startTime) =>
                    setRecordForm((f) => ({ ...f, startTime }))
                  }
                />
              </label>
              <label>
                پایان روزانه
                <TehranTimeInput
                  required
                  value={recordForm.endTime}
                  onChange={(endTime) =>
                    setRecordForm((f) => ({ ...f, endTime }))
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

            <div className="schedule-channels">
              <div className="schedule-channels-label">کانال‌های ضبط</div>
              {channels.length === 0 ? (
                <p className="muted small">
                  هنوز ورودی‌ای روی این ناشر انتخاب نشده — پس از اتصال دستگاه، کانال‌ها
                  اینجا ظاهر می‌شوند.
                </p>
              ) : (
                <div className="input-grid" role="group" aria-label="کانال‌های ضبط">
                  {channels.map((ch) => {
                    const on = recordForm.deviceIds.includes(ch.deviceId);
                    return (
                      <label
                        key={ch.deviceId}
                        className={`input-chip ${on ? "on" : ""}`}
                      >
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!recordForm.enabled}
                          onChange={() => toggleDevice(ch.deviceId)}
                        />
                        <span>{ch.label}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          <section className="schedule-section" aria-labelledby="schedule-upload-heading">
            <div className="schedule-section-head">
              <h3 id="schedule-upload-heading">آپلود خودکار</h3>
              <label className={`switch ${uploadForm.enabled ? "on" : ""}`}>
                <input
                  type="checkbox"
                  checked={uploadForm.enabled}
                  onChange={(e) =>
                    setUploadForm((f) => ({ ...f, enabled: e.target.checked }))
                  }
                />
                <span className="switch-track" aria-hidden="true" />
                <span className="switch-label">فعال</span>
              </label>
            </div>
            <p className="muted small">
              هر روز در ساعت مشخص، فقط فایل‌های جدید از تاریخ همگام‌سازی (ZIP) به سرور
              فرستاده می‌شوند.
            </p>
            <div className="schedule-grid">
              <label>
                ساعت آپلود روزانه
                <TehranTimeInput
                  required
                  value={uploadForm.uploadTime}
                  onChange={(uploadTime) =>
                    setUploadForm((f) => ({ ...f, uploadTime }))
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
          </section>

          <div className="modal-actions">
            <button type="button" className="ghost" onClick={onClose} disabled={busy}>
              انصراف
            </button>
            <button type="submit" disabled={busy}>
              {busy ? "در حال ذخیره…" : "ذخیره"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
