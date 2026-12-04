/** Display timestamps in Asia/Tehran with Jalali (Persian) calendar, 24h clock. */
const TEHRAN_JALALI_24H = {
  calendar: "persian",
  timeZone: "Asia/Tehran",
  hour12: false,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
};

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Full date+time — Jalali calendar, Tehran time, 24h. */
export function formatDateTime(value) {
  const d = parseDate(value);
  if (!d) return value ? String(value) : "—";
  try {
    return d.toLocaleString("fa-IR", {
      ...TEHRAN_JALALI_24H,
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch {
    return String(value);
  }
}

/** Time only — Tehran time, 24h. */
export function formatTime(value) {
  const d = parseDate(value);
  if (!d) return "—";
  try {
    return d.toLocaleTimeString("fa-IR", {
      timeZone: "Asia/Tehran",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "—";
  }
}

/** Today's calendar date in Tehran as Gregorian ISO (YYYY-MM-DD) for API storage. */
export function todayTehranIso() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
