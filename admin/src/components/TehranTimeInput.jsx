const HM_24 = /^([01]\d|2[0-3]):([0-5]\d)$/;

/**
 * 24-hour HH:mm field. Avoids native type="time", which follows the OS
 * AM/PM preference even when the app wants 24h Tehran wall-clock times.
 */
export default function TehranTimeInput({
  value,
  onChange,
  required = false,
  disabled = false,
  id,
}) {
  return (
    <input
      id={id}
      type="text"
      className="tehran-time-input"
      lang="en-GB"
      dir="ltr"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      placeholder="HH:MM"
      pattern="([01]\d|2[0-3]):[0-5]\d"
      title="۲۴ ساعته — مثلاً ۱۶:۳۰"
      required={required}
      disabled={disabled}
      value={value || ""}
      onChange={(e) => onChange?.(e.target.value)}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && !HM_24.test(v)) {
          e.target.setCustomValidity("ساعت را به صورت ۲۴ ساعته وارد کنید (HH:MM)");
        } else {
          e.target.setCustomValidity("");
        }
      }}
      onInput={(e) => e.target.setCustomValidity("")}
    />
  );
}
