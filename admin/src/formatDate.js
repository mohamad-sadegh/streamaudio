/** Absolute timestamps: Gregorian calendar, Latin digits, UTC (not Tehran/Jalali). */
const ABSOLUTE = {
  calendar: "gregory",
  timeZone: "UTC",
  numberingSystem: "latn",
};

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Full date+time in Gregorian UTC. */
export function formatDateTime(value) {
  const d = parseDate(value);
  if (!d) return value ? String(value) : "—";
  try {
    return `${d.toLocaleString("en-GB", ABSOLUTE)} UTC`;
  } catch {
    return String(value);
  }
}

/** Time only in Gregorian UTC. */
export function formatTime(value) {
  const d = parseDate(value);
  if (!d) return "—";
  try {
    return `${d.toLocaleTimeString("en-GB", {
      ...ABSOLUTE,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })} UTC`;
  } catch {
    return "—";
  }
}
