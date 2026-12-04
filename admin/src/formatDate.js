const GREGORIAN = { calendar: "gregory" };

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Full date+time in Persian locale with Gregorian calendar. */
export function formatDateTime(value) {
  const d = parseDate(value);
  if (!d) return value ? String(value) : "—";
  try {
    return d.toLocaleString("fa-IR", GREGORIAN);
  } catch {
    return String(value);
  }
}

/** Time only in Persian locale (Gregorian calendar flag for consistency). */
export function formatTime(value) {
  const d = parseDate(value);
  if (!d) return "—";
  try {
    return d.toLocaleTimeString("fa-IR", {
      ...GREGORIAN,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "—";
  }
}
