import DatePicker from "react-multi-date-picker";
import DateObject from "react-date-object";
import gregorian from "react-date-object/calendars/gregorian";
import persian from "react-date-object/calendars/persian";
import gregorian_en from "react-date-object/locales/gregorian_en";
import persian_fa from "react-date-object/locales/persian_fa";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function toPickerValue(isoYmd) {
  if (!isoYmd || !ISO_DATE.test(isoYmd)) return null;
  try {
    return new DateObject({
      date: isoYmd,
      format: "YYYY-MM-DD",
      calendar: gregorian,
      locale: gregorian_en,
    }).convert(persian, persian_fa);
  } catch {
    return null;
  }
}

/** Gregorian YYYY-MM-DD with Latin digits. persian_fa digits fail API validation. */
function toIsoYmd(dateObj) {
  if (!dateObj) return "";
  try {
    const iso = new DateObject(dateObj)
      .convert(gregorian, gregorian_en)
      .format("YYYY-MM-DD");
    return ISO_DATE.test(iso) ? iso : "";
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
