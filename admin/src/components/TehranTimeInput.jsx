import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const HM_24 = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

function parseHm(value) {
  if (!value || !HM_24.test(value)) return { hour: "00", minute: "00" };
  const [hour, minute] = value.split(":");
  return { hour, minute };
}

function padHm(hour, minute) {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * 24-hour HH:mm picker (Asia/Tehran wall-clock). Avoids native type="time"
 * which follows the OS AM/PM preference.
 */
export default function TehranTimeInput({
  value,
  onChange,
  required = false,
  disabled = false,
  id,
}) {
  const autoId = useId();
  const fieldId = id || autoId;
  const rootRef = useRef(null);
  const panelRef = useRef(null);
  const hourListRef = useRef(null);
  const minuteListRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState(null);
  const { hour, minute } = parseHm(value);
  const display = value && HM_24.test(value) ? value : "—:—";

  useLayoutEffect(() => {
    if (!open || !rootRef.current) {
      setPanelStyle(null);
      return undefined;
    }

    function place() {
      const rect = rootRef.current.getBoundingClientRect();
      const panelH = 280;
      const gap = 6;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < panelH && rect.top > spaceBelow;
      const width = Math.max(rect.width, 200);
      const left = Math.min(
        Math.max(8, rect.left),
        window.innerWidth - width - 8,
      );
      setPanelStyle({
        position: "fixed",
        left,
        width,
        top: openUp ? undefined : rect.bottom + gap,
        bottom: openUp ? window.innerHeight - rect.top + gap : undefined,
        zIndex: 120,
      });
    }

    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;

    function onDocPointer(e) {
      const inTrigger = rootRef.current?.contains(e.target);
      const inPanel = panelRef.current?.contains(e.target);
      if (!inTrigger && !inPanel) setOpen(false);
    }
    function onKey(e) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDocPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const hourEl = hourListRef.current?.querySelector('[aria-selected="true"]');
    const minuteEl = minuteListRef.current?.querySelector('[aria-selected="true"]');
    hourEl?.scrollIntoView({ block: "center" });
    minuteEl?.scrollIntoView({ block: "center" });
  }, [open, hour, minute]);

  function pickHour(nextHour) {
    onChange?.(padHm(nextHour, minute));
  }

  function pickMinute(nextMinute) {
    onChange?.(padHm(hour, nextMinute));
  }

  const panel =
    open && panelStyle
      ? createPortal(
          <div
            id={`${fieldId}-panel`}
            className="tehran-time-panel"
            role="dialog"
            aria-label="انتخاب ساعت ۲۴ ساعته"
            ref={panelRef}
            style={panelStyle}
          >
            <div className="tehran-time-columns">
              <div className="tehran-time-col">
                <div className="tehran-time-col-label">ساعت</div>
                <ul
                  className="tehran-time-list"
                  ref={hourListRef}
                  role="listbox"
                  aria-label="ساعت"
                >
                  {HOURS.map((h) => (
                    <li key={h}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={h === hour}
                        className={h === hour ? "on" : ""}
                        onClick={() => pickHour(h)}
                      >
                        {h}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="tehran-time-col">
                <div className="tehran-time-col-label">دقیقه</div>
                <ul
                  className="tehran-time-list"
                  ref={minuteListRef}
                  role="listbox"
                  aria-label="دقیقه"
                >
                  {MINUTES.map((m) => (
                    <li key={m}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={m === minute}
                        className={m === minute ? "on" : ""}
                        onClick={() => pickMinute(m)}
                      >
                        {m}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="tehran-time-panel-foot">
              <span className="muted small" dir="ltr" lang="en-GB">
                {padHm(hour, minute)}
              </span>
              <button type="button" className="ghost" onClick={() => setOpen(false)}>
                تأیید
              </button>
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      className={`tehran-time-picker ${open ? "open" : ""} ${disabled ? "disabled" : ""}`}
      ref={rootRef}
    >
      <button
        id={fieldId}
        type="button"
        className="tehran-time-trigger"
        lang="en-GB"
        dir="ltr"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={`${fieldId}-panel`}
        title="۲۴ ساعته — مثلاً ۱۶:۳۰"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tehran-time-value">{display}</span>
        <span className="tehran-time-chevron" aria-hidden>
          ▾
        </span>
      </button>

      {panel}

      <input
        type="text"
        className="tehran-time-required-mirror"
        tabIndex={-1}
        aria-hidden
        required={required}
        value={value && HM_24.test(value) ? value : ""}
        onChange={() => {}}
      />
    </div>
  );
}
