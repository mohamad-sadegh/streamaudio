import DatePicker from "react-multi-date-picker";
import DateObject from "react-date-object";
import gregorian from "react-date-object/calendars/gregorian";
import persian from "react-date-object/calendars/persian";
import persian_fa from "react-date-object/locales/persian_fa";

function toPickerValue(isoYmd) {
  if (!isoYmd || !/^\d{4}-\d{2}-\d{2}$/.test(isoYmd)) return null;
  try {
    return new DateObject({
      date: isoYmd,
      format: "YYYY-MM-DD",
      calendar: gregorian,
    }).convert(persian);
  } catch {
    return null;
  }
}

function toIsoYmd(dateObj) {
  if (!dateObj) return "";
  try {
    return dateObj.convert(gregorian).format("YYYY-MM-DD");
  } catch {
    return "";
  }
}

/**
 * Jalali calendar picker. Value in/out is Gregorian ISO YYYY-MM-DD (API wire format).
 */
export default function JalaliDateInput({
  value,
  onChange,
  required = false,
  disabled = false,
  id,
}) {
  return (
    <div className="jalali-datepicker-wrap">
      <DatePicker
        id={id}
        value={toPickerValue(value)}
        onChange={(d) => onChange?.(toIsoYmd(d))}
        calendar={persian}
        locale={persian_fa}
        format="YYYY/MM/DD"
        calendarPosition="bottom-center"
        disabled={disabled}
        editable={false}
        inputClass="jalali-input"
        containerClassName="jalali-datepicker"
        placeholder="انتخاب تاریخ شمسی"
      />
      {/* Native required check against wire value */}
      <input
        type="text"
        className="jalali-required-mirror"
        tabIndex={-1}
        aria-hidden
        required={required}
        value={value || ""}
        onChange={() => {}}
      />
    </div>
  );
}
