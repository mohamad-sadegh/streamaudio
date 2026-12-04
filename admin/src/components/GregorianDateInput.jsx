const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value) {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Gregorian-only date field (YYYY-MM-DD). Avoids native date inputs, which
 * follow page lang=fa and open a Persian calendar on Chromium.
 */
export default function GregorianDateInput({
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
      className="gregorian-input"
      lang="en-GB"
      dir="ltr"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      placeholder="YYYY-MM-DD"
      pattern="\d{4}-\d{2}-\d{2}"
      title="Gregorian date as YYYY-MM-DD"
      required={required}
      disabled={disabled}
      value={value || ""}
      onChange={(e) => onChange?.(e.target.value)}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v && !isValidIsoDate(v)) {
          e.target.setCustomValidity("Use Gregorian date YYYY-MM-DD");
        } else {
          e.target.setCustomValidity("");
        }
      }}
      onInput={(e) => e.target.setCustomValidity("")}
    />
  );
}
