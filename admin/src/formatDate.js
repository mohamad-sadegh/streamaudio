const TEHRAN = "Asia/Tehran";

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function partMap(parts) {
  const map = Object.create(null);
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return map;
}

/** Build HH:MM:SS from parts — never includes AM/PM / dayPeriod. */
function formatHms24(d, withSeconds = true) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TEHRAN,
    hour: "2-digit",
    minute: "2-digit",
    second: withSeconds ? "2-digit" : undefined,
    hourCycle: "h23",
  }).formatToParts(d);
  const m = partMap(parts);
  const hms = withSeconds
    ? `${m.hour}:${m.minute}:${m.second}`
    : `${m.hour}:${m.minute}`;
  return hms;
}

/** Jalali calendar date in Tehran (no clock). */
function formatJalaliDate(d) {
  return new Intl.DateTimeFormat("fa-IR", {
    calendar: "persian",
    timeZone: TEHRAN,
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(d);
}

/** Full date+time — Jalali + Tehran, forced 24h (no AM/PM). */
export function formatDateTime(value) {
  const d = parseDate(value);
  if (!d) return value ? String(value) : "—";
  try {
    return `${formatJalaliDate(d)}، ${formatHms24(d, true)}`;
  } catch {
    return String(value);
  }
}

/** Time only — Tehran, forced 24h. */
export function formatTime(value) {
  const d = parseDate(value);
  if (!d) return "—";
  try {
    return formatHms24(d, true);
  } catch {
    return "—";
  }
}

/** Today's calendar date in Tehran as Gregorian ISO (YYYY-MM-DD) for API storage. */
export function todayTehranIso() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TEHRAN,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
