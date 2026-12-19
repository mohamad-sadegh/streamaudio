import { useCallback, useEffect, useMemo, useState } from "react";
import { Publishers } from "../api.js";
import { formatDateTime } from "../formatDate.js";

const TEHRAN = "Asia/Tehran";
const FETCH_POLL_MS = 400;
const FETCH_TIMEOUT_MS = 2 * 60_000;
/** Re-nudge only if the first upload likely stalled — avoid piling duplicate fetches. */
const FETCH_NUDGE_MS = 15_000;
/** Brief WS blips during upload must not abort the wait. */
const DISCONNECT_GRACE_MS = 25_000;

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v.toLocaleString("fa-IR")} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

function partMap(parts) {
  const map = Object.create(null);
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return map;
}

/** Jalali YY.MM.DD in Tehran — matches recording filename day stamp. */
function jalaliFileDay(d) {
  try {
    const parts = new Intl.DateTimeFormat("en-u-ca-persian", {
      timeZone: TEHRAN,
      year: "2-digit",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);
    const m = partMap(parts);
    const yy = String(m.year || "").replace(/\D/g, "").slice(-2).padStart(2, "0");
    const mm = String(m.month || "").replace(/\D/g, "").padStart(2, "0");
    const dd = String(m.day || "").replace(/\D/g, "").padStart(2, "0");
    if (yy.length !== 2 || mm.length !== 2 || dd.length !== 2) return "";
    return `${yy}.${mm}.${dd}`;
  } catch {
    return "";
  }
}

/** Prefer filename stamp (authoritative); then startedAt / uploadedAt. */
function tehranDayKey(startedAt, filename, uploadedAt) {
  const name = String(filename || "");
  // Scheduled / sealed: EX1_05.09.20_16.45.m4a(.sae)
  const jalali = name.match(/(?:^|_)(\d{2})\.(\d{2})\.(\d{2})(?:_|\.)/);
  if (jalali) {
    return `${jalali[1]}.${jalali[2]}.${jalali[3]}`;
  }
  // Legacy window: Label_2024-08-24_16-45_17-00.m4a
  const legacy = name.match(/_(\d{4}-\d{2}-\d{2})_/);
  if (legacy) {
    const gd = new Date(`${legacy[1]}T12:00:00+03:30`);
    if (!Number.isNaN(gd.getTime())) {
      const key = jalaliFileDay(gd);
      if (key) return key;
    }
  }
  // Manual phone capture: Recording_20261211_163045.m4a
  const compact = name.match(/(?:^|_)(\d{4})(\d{2})(\d{2})(?:_|$)/);
  if (compact) {
    const gd = new Date(
      `${compact[1]}-${compact[2]}-${compact[3]}T12:00:00+03:30`,
    );
    if (!Number.isNaN(gd.getTime())) {
      const key = jalaliFileDay(gd);
      if (key) return key;
    }
  }
  for (const value of [startedAt, uploadedAt]) {
    const d = value ? new Date(value) : null;
    if (d && !Number.isNaN(d.getTime())) {
      const key = jalaliFileDay(d);
      if (key) return key;
    }
  }
  return "";
}

const JALALI_MONTHS = [
  "فروردین",
  "اردیبهشت",
  "خرداد",
  "تیر",
  "مرداد",
  "شهریور",
  "مهر",
  "آبان",
  "آذر",
  "دی",
  "بهمن",
  "اسفند",
];

function dayLabel(key) {
  if (!key) return "بدون تاریخ";
  const jalali = String(key).match(/^(\d{2})\.(\d{2})\.(\d{2})$/);
  if (jalali) {
    const yy = Number(jalali[1]);
    const jm = Number(jalali[2]);
    const jd = Number(jalali[3]);
    if (jm >= 1 && jm <= 12 && jd >= 1 && jd <= 31) {
      const monthName = JALALI_MONTHS[jm - 1] || String(jm);
      const fa = (n) => Number(n).toLocaleString("fa-IR", { useGrouping: false });
      return `${fa(jd)} ${monthName} ${fa(1400 + yy)}`;
    }
  }
  const iso = String(key).match(/^(\d{4}-\d{2}-\d{2})$/);
  const d = iso
    ? new Date(`${iso[1]}T12:00:00+03:30`)
    : new Date(`${key}T12:00:00+03:30`);
  if (!Number.isNaN(d.getTime())) {
    try {
      return new Intl.DateTimeFormat("fa-IR", {
        calendar: "persian",
        timeZone: TEHRAN,
        year: "numeric",
        month: "long",
        day: "numeric",
      }).format(d);
    } catch {
      /* fall through */
    }
  }
  return key;
}

function publisherTitle(pub) {
  const label = (pub?.label || "").trim();
  return label || pub?.username || "دستگاه";
}

function matches(text, query) {
  if (!query) return true;
  return String(text || "").toLowerCase().includes(query.trim().toLowerCase());
}

function fileKey(file) {
  return file.id || `phone:${file.phoneFilename || file.filename}`;
}

function locationLabel(file) {
  if (file?.inProgress) return "در حال ضبط";
  const loc = file?.location || (file?.onServer ? (file?.onPhone ? "both" : "server") : "phone");
  if (loc === "both") return "سرور و گوشی";
  if (loc === "phone") return "گوشی";
  return "سرور";
}

function locationClass(file) {
  if (file?.inProgress) return "progress";
  const loc = file?.location || (file?.onServer ? (file?.onPhone ? "both" : "server") : "phone");
  if (loc === "both" || loc === "phone" || loc === "server") return loc;
  return "server";
}

function logicalName(file) {
  return String(file?.filename || file?.phoneFilename || "").replace(/\.sae$/i, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function saveBlob(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename || "recording.m4a";
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  }
}

/** Same-origin cookie download that still works after long async waits. */
function downloadViaIframe(url) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.display = "none";
  iframe.src = url;
  document.body.appendChild(iframe);
  setTimeout(() => {
    try {
      iframe.remove();
    } catch {
      /* ignore */
    }
  }, 120_000);
}

export default function FileManager({ publisherId = null }) {
  const locked = Boolean(publisherId);
  const [library, setLibrary] = useState([]);
  const [files, setFiles] = useState([]);
  const [deviceConnected, setDeviceConnected] = useState(false);
  const [phoneReportedAt, setPhoneReportedAt] = useState(null);
  const [browseId, setBrowseId] = useState(null);
  const [day, setDay] = useState(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState([]);
  const [playingId, setPlayingId] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rowBusy, setRowBusy] = useState(null);
  /** @type {[{phase:string,label:string,percent:number,detail:string}|null, Function]} */
  const [dlProgress, setDlProgress] = useState(null);

  const activePublisherId = locked ? publisherId : browseId;

  const load = useCallback(async () => {
    if (!activePublisherId) {
      const data = await Publishers.listLibrary();
      setLibrary(data.publishers || []);
      setFiles([]);
      setDeviceConnected(false);
      setPhoneReportedAt(null);
      return;
    }
    const data = await Publishers.listFiles(activePublisherId);
    setFiles(data.files || []);
    setDeviceConnected(Boolean(data.deviceConnected));
    setPhoneReportedAt(data.phoneReportedAt ?? null);
  }, [activePublisherId]);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    setError("");
    load()
      .catch((err) => {
        if (!cancel) setError(err.message);
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    const timer = setInterval(() => {
      load().catch(() => {});
    }, 8000);
    return () => {
      cancel = true;
      clearInterval(timer);
    };
  }, [load]);

  useEffect(() => {
    setBrowseId(null);
    setDay(null);
    setQuery("");
    setSelected([]);
    setPlayingId(null);
  }, [publisherId]);

  const publisher = useMemo(() => {
    if (!activePublisherId) return null;
    return library.find((item) => item.id === activePublisherId) || null;
  }, [library, activePublisherId]);

  const days = useMemo(() => {
    const groups = new Map();
    for (const file of files) {
      const key = tehranDayKey(file.startedAt, file.filename, file.uploadedAt);
      const bucket = groups.get(key) || { key, count: 0, bytes: 0 };
      bucket.count += 1;
      bucket.bytes += Number(file.sizeBytes) || 0;
      groups.set(key, bucket);
    }
    return [...groups.values()].sort((a, b) => {
      if (!a.key) return 1;
      if (!b.key) return -1;
      return a.key < b.key ? 1 : -1;
    });
  }, [files]);

  const visibleFiles = useMemo(() => {
    if (day === null) return [];
    return files
      .filter(
        (file) =>
          tehranDayKey(file.startedAt, file.filename, file.uploadedAt) === day,
      )
      .sort((a, b) =>
        String(b.startedAt || b.uploadedAt || b.filename || "").localeCompare(
          String(a.startedAt || a.uploadedAt || a.filename || ""),
        ),
      );
  }, [files, day]);

  const filteredPublishers = library.filter((item) =>
    matches(`${publisherTitle(item)} ${item.username}`, query),
  );
  const filteredDays = days.filter((item) => matches(dayLabel(item.key), query));
  const filteredFiles = visibleFiles.filter((file) => matches(file.filename, query));

  const selectedFiles = visibleFiles.filter((file) => selected.includes(fileKey(file)));
  const playing = files.find((file) => file.id === playingId) || null;

  function openPublisher(item) {
    setBrowseId(item.id);
    setDay(null);
    setQuery("");
    setSelected([]);
    setPlayingId(null);
    setLoading(true);
  }

  function openDay(key) {
    setDay(key);
    setQuery("");
    setSelected([]);
  }

  function goUp() {
    setQuery("");
    setSelected([]);
    if (day !== null) {
      setDay(null);
      setPlayingId(null);
      return;
    }
    if (!locked && browseId) {
      setBrowseId(null);
      setPlayingId(null);
      setLoading(true);
    }
  }

  function toggleFile(key, additive) {
    setSelected((current) => {
      if (additive) {
        return current.includes(key)
          ? current.filter((item) => item !== key)
          : [...current, key];
      }
      return current.length === 1 && current[0] === key ? [] : [key];
    });
  }

  async function waitUntilOnServer(logicalNames, fetchNames, onTick) {
    const wanted = new Set(
      logicalNames.map((n) => String(n || "").replace(/\.sae$/i, "")).filter(Boolean),
    );
    if (wanted.size === 0) return [];
    const startedAt = Date.now();
    const deadline = startedAt + FETCH_TIMEOUT_MS;
    let attempt = 0;
    let lastNudge = startedAt;
    let disconnectedSince = null;
    let ready = [];
    while (Date.now() < deadline) {
      attempt += 1;
      const data = await Publishers.listFiles(activePublisherId);
      setFiles(data.files || []);
      setDeviceConnected(Boolean(data.deviceConnected));
      setPhoneReportedAt(data.phoneReportedAt ?? null);
      ready = (data.files || []).filter((f) => {
        const logical = logicalName(f);
        return (
          Boolean(f.id) &&
          [...wanted].some((w) => w.toLowerCase() === logical.toLowerCase())
        );
      });
      const elapsed = Date.now() - startedAt;
      const syncPercent = Math.min(90, Math.round((elapsed / FETCH_TIMEOUT_MS) * 90));
      onTick?.({
        ready: ready.length,
        wanted: wanted.size,
        attempt,
        percent: syncPercent,
      });
      if (ready.length >= wanted.size) return ready;

      if (data.deviceConnected) {
        disconnectedSince = null;
      } else {
        if (disconnectedSince == null) disconnectedSince = Date.now();
        // Upload can briefly look offline; only fail after a sustained disconnect.
        if (Date.now() - disconnectedSince >= DISCONNECT_GRACE_MS) {
          throw new Error("دستگاه قطع شد؛ دریافت فایل کامل نشد");
        }
      }

      if (
        data.deviceConnected &&
        Date.now() - lastNudge >= FETCH_NUDGE_MS
      ) {
        lastNudge = Date.now();
        try {
          await Publishers.fetchFiles(activePublisherId, fetchNames);
        } catch {
          /* keep waiting; next poll may still succeed */
        }
      }
      await sleep(FETCH_POLL_MS);
    }
    if (ready.length > 0) {
      return ready;
    }
    throw new Error(
      `زمان دریافت فایل از گوشی به پایان رسید (${wanted.size.toLocaleString("fa-IR")} فایل)`,
    );
  }

  /** Ensure files exist on server (fetch from phone when needed). Returns files with ids. */
  async function ensureOnServer(list, onProgress) {
    if (!activePublisherId || list.length === 0) return [];
    const needFetch = list.filter((f) => !f.id);
    const already = list.filter((f) => f.id);
    if (needFetch.length === 0) return already;

    const blocked = needFetch.filter((f) => f.inProgress);
    if (blocked.length > 0) {
      throw new Error("فایل در حال ضبط است؛ پس از پایان ضبط دوباره تلاش کنید");
    }
    if (!deviceConnected) {
      throw new Error("برای دانلود از گوشی، دستگاه باید آنلاین باشد");
    }

    const names = [
      ...new Set(
        needFetch
          .flatMap((f) => [f.phoneFilename, f.filename, logicalName(f)])
          .filter(Boolean)
          .map((n) => String(n).trim()),
      ),
    ];
    if (names.length === 0) {
      throw new Error("نام فایل برای دریافت از گوشی مشخص نیست");
    }

    onProgress?.({
      phase: "phone",
      label: "دریافت از گوشی",
      percent: 5,
      detail: `${needFetch.length.toLocaleString("fa-IR")} فایل`,
    });

    await Publishers.fetchFiles(activePublisherId, names);
    const ready = await waitUntilOnServer(
      needFetch.map((f) => f.filename || f.phoneFilename),
      names,
      (tick) => {
        onProgress?.({
          phase: "phone",
          label: "دریافت از گوشی",
          percent: Math.max(5, tick.percent),
          detail: `${tick.ready.toLocaleString("fa-IR")} از ${tick.wanted.toLocaleString("fa-IR")} آماده`,
        });
      },
    );
    const byLogical = new Map(
      ready.map((f) => [logicalName(f).toLowerCase(), f]),
    );
    const merged = [
      ...already,
      ...needFetch
        .map((f) => byLogical.get(logicalName(f).toLowerCase()))
        .filter(Boolean),
    ];
    if (merged.length === 0) {
      throw new Error("فایل پس از همگام‌سازی روی سرور پیدا نشد");
    }
    return merged;
  }

  async function triggerDownload(fileId, filename, onBytes, { afterLongWait = false } = {}) {
    if (!activePublisherId || !fileId) return;
    const url = Publishers.downloadFileUrl(activePublisherId, fileId);

    // After phone sync the click gesture is gone — iframe + Content-Disposition is reliable.
    if (afterLongWait) {
      onBytes?.(1, 1);
      downloadViaIframe(url);
      await sleep(600);
      return;
    }

    const res = await fetch(url, { credentials: "include" });
    if (res.status === 401) {
      window.dispatchEvent(new Event("sa:session-lost"));
    }
    if (!res.ok) {
      let detail = "";
      try {
        const data = await res.json();
        detail = data?.detail || data?.error || "";
      } catch {
        /* ignore */
      }
      throw new Error(detail || `دانلود ناموفق بود (${res.status})`);
    }

    const total = Number(res.headers.get("content-length")) || 0;
    if (!res.body || !res.body.getReader) {
      const blob = await res.blob();
      onBytes?.(blob.size, blob.size || total);
      if (blob.size > 0) saveBlob(blob, filename);
      else downloadViaIframe(url);
      return;
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onBytes?.(received, total);
    }
    const blob = new Blob(chunks, { type: "audio/mp4" });
    if (blob.size <= 0) {
      downloadViaIframe(url);
      return;
    }
    try {
      saveBlob(blob, filename || "recording.m4a");
    } catch {
      downloadViaIframe(url);
    }
  }

  async function runDownloads(list, rowKey = null) {
    if (!activePublisherId || list.length === 0) return;
    const neededPhoneSync = list.some((f) => !f.id);
    setBusy(true);
    if (rowKey) setRowBusy(rowKey);
    setError("");
    setDlProgress({
      phase: "prepare",
      label: "آماده‌سازی دانلود",
      percent: 0,
      detail: "",
    });
    try {
      const ready = await ensureOnServer(list, setDlProgress);
      if (ready.length === 0) {
        throw new Error("فایلی برای دانلود آماده نشد");
      }
      for (let i = 0; i < ready.length; i += 1) {
        const file = ready[i];
        setDlProgress({
          phase: "download",
          label: `دانلود ${file.filename || ""}`,
          percent: Math.round((i / ready.length) * 100),
          detail: `${(i + 1).toLocaleString("fa-IR")} از ${ready.length.toLocaleString("fa-IR")}`,
        });
        await triggerDownload(
          file.id,
          file.filename,
          (received, total) => {
            const filePct = total > 0 ? received / total : neededPhoneSync ? 1 : 0;
            const overall = Math.round(((i + filePct) / ready.length) * 100);
            setDlProgress({
              phase: "download",
              label: `دانلود ${file.filename || ""}`,
              percent: Math.min(99, overall),
              detail:
                total > 0
                  ? `${formatBytes(received)} / ${formatBytes(total)}`
                  : neededPhoneSync
                    ? "ارسال به مرورگر…"
                    : formatBytes(received),
            });
          },
          { afterLongWait: neededPhoneSync },
        );
        if (i < ready.length - 1) await sleep(500);
      }
      setDlProgress({
        phase: "done",
        label: "دانلود کامل شد",
        percent: 100,
        detail: `${ready.length.toLocaleString("fa-IR")} فایل`,
      });
      await load();
      await sleep(900);
    } catch (err) {
      setError(err.message || "دانلود ناموفق بود");
    } finally {
      setBusy(false);
      setRowBusy(null);
      setDlProgress(null);
    }
  }

  async function downloadFiles(list) {
    await runDownloads(list);
  }

  async function playFile(file) {
    if (!activePublisherId || !file) return;
    const key = fileKey(file);
    setRowBusy(key);
    setError("");
    setDlProgress({
      phase: "phone",
      label: "آماده‌سازی پخش",
      percent: 0,
      detail: file.filename || "",
    });
    try {
      const [ready] = await ensureOnServer([file], setDlProgress);
      if (!ready?.id) throw new Error("فایل برای پخش آماده نشد");
      setPlayingId(ready.id);
      setSelected([fileKey(ready)]);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setRowBusy(null);
      setDlProgress(null);
    }
  }

  async function downloadOne(file) {
    await runDownloads([file], fileKey(file));
  }

  async function syncNow() {
    if (!activePublisherId) return;
    setBusy(true);
    setError("");
    try {
      await Publishers.syncFiles(activePublisherId);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function removeFiles(list, { confirmLabel } = {}) {
    if (!activePublisherId || list.length === 0) return;
    const deletable = list.filter((f) => f.id);
    if (deletable.length === 0) {
      setError("فقط فایل‌های روی سرور را می‌توان حذف کرد");
      return;
    }
    const label =
      confirmLabel ||
      (deletable.length === 1
        ? "این فایل از سرور حذف شود؟"
        : `${deletable.length.toLocaleString("fa-IR")} فایل از سرور حذف شوند؟`);
    if (!confirm(label)) return;

    const ids = deletable.map((f) => f.id);
    const idSet = new Set(ids);
    // Optimistic UI — remove from list immediately, then confirm with API.
    const previous = files;
    setFiles((current) =>
      current.map((f) => {
        if (!f.id || !idSet.has(f.id)) return f;
        if (f.onPhone || f.location === "phone" || f.location === "both") {
          return {
            ...f,
            id: null,
            onServer: false,
            location: "phone",
            uploadedAt: null,
          };
        }
        return null;
      }).filter(Boolean),
    );
    if (deletable.some((file) => file.id === playingId)) setPlayingId(null);
    setSelected([]);

    setBusy(true);
    setError("");
    try {
      await Publishers.deleteFiles(activePublisherId, ids);
      await load();
    } catch (err) {
      setFiles(previous);
      setError(err.message || "حذف ناموفق بود");
      await load().catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  async function removeOne(file) {
    if (!file?.id) {
      setError("فقط فایل‌های روی سرور را می‌توان حذف کرد");
      return;
    }
    await removeFiles([file]);
  }

  async function removeDayFolder(dayKey) {
    if (!activePublisherId) return;
    const dayFiles = files.filter(
      (file) =>
        tehranDayKey(file.startedAt, file.filename, file.uploadedAt) === dayKey,
    );
    const deletable = dayFiles.filter((f) => f.id);
    if (deletable.length === 0) {
      setError("در این پوشه فایل روی سرور نیست");
      return;
    }
    await removeFiles(deletable, {
      confirmLabel: `پوشه «${dayLabel(dayKey)}» — ${deletable.length.toLocaleString("fa-IR")} فایل از سرور حذف شوند؟`,
    });
  }

  const atRoot = !activePublisherId;
  const canGoUp = day !== null || (!locked && Boolean(browseId));
  const crumbPublisher = locked ? "این دستگاه" : publisherTitle(publisher || { username: "دستگاه" });
  const anyBusy = busy || Boolean(rowBusy);
  const canDeleteSelected = selectedFiles.some((f) => f.id);
  const canDeleteAll = filteredFiles.some((f) => f.id);

  return (
    <div className="fm">
      <p className="muted small fm-hint">
        فایل‌های روی سرور و گوشی. اگر فقط روی گوشی باشد، با شنیدن یا دانلود ابتدا همگام می‌شود.
      </p>
      <div className="fm-toolbar">
        <button type="button" className="ghost" onClick={goUp} disabled={!canGoUp || anyBusy}>
          بازگشت
        </button>
        <nav className="fm-crumb" aria-label="مسیر">
          {locked ? null : (
            <button
              type="button"
              className={atRoot ? "current" : ""}
              onClick={() => {
                setBrowseId(null);
                setDay(null);
                setSelected([]);
                setPlayingId(null);
                setQuery("");
              }}
            >
              همه دستگاه‌ها
            </button>
          )}
          {activePublisherId ? (
            <>
              {locked ? null : <span className="fm-sep">/</span>}
              <button
                type="button"
                className={day === null ? "current" : ""}
                onClick={() => {
                  setDay(null);
                  setSelected([]);
                  setPlayingId(null);
                }}
              >
                {crumbPublisher}
              </button>
            </>
          ) : null}
          {day !== null ? (
            <>
              <span className="fm-sep">/</span>
              <span className="current">{dayLabel(day)}</span>
            </>
          ) : null}
        </nav>
        <input
          className="fm-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="جستجو"
          aria-label="جستجو"
        />
        {activePublisherId ? (
          <button
            type="button"
            className="ghost"
            disabled={anyBusy || !deviceConnected}
            title={deviceConnected ? "همگام‌سازی فوری با گوشی" : "دستگاه آنلاین نیست"}
            onClick={() => syncNow()}
          >
            همگام‌سازی
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          disabled={anyBusy}
          onClick={() => {
            setError("");
            load().catch((err) => setError(err.message));
          }}
        >
          نوسازی
        </button>
      </div>

      {activePublisherId ? (
        <p className="muted small fm-status">
          {deviceConnected ? "گوشی آنلاین" : "گوشی آفلاین"}
          {phoneReportedAt
            ? ` · فهرست محلی ${formatDateTime(new Date(Number(phoneReportedAt) * 1000).toISOString())}`
            : deviceConnected
              ? " · در انتظار فهرست فایل گوشی"
              : ""}
        </p>
      ) : null}

      {day !== null && filteredFiles.length > 0 ? (
        <div className="fm-actions">
          <span className="muted small">
            {filteredFiles.length.toLocaleString("fa-IR")} فایل
            {selectedFiles.length > 0
              ? ` · ${selectedFiles.length.toLocaleString("fa-IR")} انتخاب‌شده`
              : ""}
          </span>
          <button
            type="button"
            className="ghost"
            disabled={anyBusy}
            onClick={() => downloadFiles(selectedFiles.length > 0 ? selectedFiles : filteredFiles)}
          >
            {selectedFiles.length > 0 ? "دانلود انتخاب‌شده" : "دانلود همه"}
          </button>
          <button
            type="button"
            className="danger"
            disabled={anyBusy || !(selectedFiles.length > 0 ? canDeleteSelected : canDeleteAll)}
            onClick={() => removeFiles(selectedFiles.length > 0 ? selectedFiles : filteredFiles)}
          >
            {selectedFiles.length > 0 ? "حذف انتخاب‌شده" : "حذف همه"}
          </button>
        </div>
      ) : null}

      {error ? <p className="error">{error}</p> : null}

      {dlProgress ? (
        <div className="fm-dl-progress" role="status" aria-live="polite">
          <div className="fm-dl-progress-meta">
            <strong>{dlProgress.label}</strong>
            <span className="muted small">
              {dlProgress.detail}
              {dlProgress.detail ? " · " : ""}
              {`${Math.round(dlProgress.percent || 0).toLocaleString("fa-IR")}٪`}
            </span>
          </div>
          <div
            className={`fm-dl-bar${dlProgress.phase === "phone" ? " indeterminate" : ""}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(dlProgress.percent || 0)}
            role="progressbar"
          >
            <span style={{ width: `${Math.max(4, Math.min(100, dlProgress.percent || 0))}%` }} />
          </div>
        </div>
      ) : null}

      <div className="fm-list" role="list">
        {loading && atRoot && library.length === 0 ? (
          <p className="muted fm-empty">در حال بارگذاری…</p>
        ) : null}
        {loading && activePublisherId && files.length === 0 && !error ? (
          <p className="muted fm-empty">در حال بارگذاری…</p>
        ) : null}

        {!loading && !error && atRoot && filteredPublishers.length === 0 ? (
          <p className="muted fm-empty">دستگاهی برای نمایش نیست.</p>
        ) : null}

        {atRoot
          ? filteredPublishers.map((item) => (
              <button
                key={item.id}
                type="button"
                className="fm-row"
                onClick={() => openPublisher(item)}
              >
                <FolderIcon />
                <span className="fm-name">
                  {publisherTitle(item)}
                  {item.label && item.username ? (
                    <span className="muted small"> {item.username}</span>
                  ) : null}
                </span>
                <span className="fm-meta muted small">
                  {Number(item.fileCount || 0).toLocaleString("fa-IR")} فایل ·{" "}
                  {formatBytes(item.totalBytes)}
                </span>
              </button>
            ))
          : null}

        {!atRoot && day === null && !loading && !error && filteredDays.length === 0 ? (
          <p className="muted fm-empty">هنوز فایلی روی سرور یا گوشی نیست.</p>
        ) : null}

        {!atRoot && day === null
          ? filteredDays.map((item) => {
              const dayFiles = files.filter(
                (file) =>
                  tehranDayKey(file.startedAt, file.filename, file.uploadedAt) ===
                  item.key,
              );
              const canDeleteDay = dayFiles.some((f) => f.id);
              return (
                <div key={item.key || "none"} className="fm-row folder-row" role="listitem">
                  <button
                    type="button"
                    className="fm-row-main"
                    onClick={() => openDay(item.key)}
                  >
                    <FolderIcon />
                    <span className="fm-name">{dayLabel(item.key)}</span>
                    <span className="fm-meta muted small">
                      {item.count.toLocaleString("fa-IR")} فایل · {formatBytes(item.bytes)}
                    </span>
                  </button>
                  <span className="fm-row-actions">
                    <button
                      type="button"
                      className="danger fm-row-btn"
                      disabled={anyBusy || !canDeleteDay}
                      title={
                        canDeleteDay
                          ? "حذف فایل‌های این پوشه از سرور"
                          : "فایلی روی سرور نیست"
                      }
                      onClick={() => removeDayFolder(item.key)}
                    >
                      حذف
                    </button>
                  </span>
                </div>
              );
            })
          : null}

        {day !== null && filteredFiles.length === 0 ? (
          <p className="muted fm-empty">فایلی در این روز نیست.</p>
        ) : null}

        {day !== null
          ? filteredFiles.map((file) => {
              const key = fileKey(file);
              const on = selected.includes(key);
              const thisBusy = rowBusy === key;
              return (
                <div
                  key={key}
                  className={`fm-row file${on ? " selected" : ""}`}
                  role="listitem"
                  onClick={() => toggleFile(key, false)}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleFile(key, true)}
                    aria-label={file.filename}
                  />
                  <AudioIcon />
                  <span className="fm-name fm-name-inline">
                    <span className="mono">{file.filename}</span>
                    <span className="fm-badge fm-size-badge">{formatBytes(file.sizeBytes)}</span>
                    <span className={`fm-badge loc-${locationClass(file)}`}>
                      {locationLabel(file)}
                    </span>
                  </span>
                  <span className="fm-row-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="ghost fm-row-btn"
                      disabled={anyBusy || file.inProgress}
                      title={file.inProgress ? "در حال ضبط" : "شنیدن"}
                      onClick={() => playFile(file)}
                    >
                      {thisBusy ? "…" : "شنیدن"}
                    </button>
                    <button
                      type="button"
                      className="ghost fm-row-btn"
                      disabled={anyBusy || file.inProgress}
                      title={file.inProgress ? "در حال ضبط" : "دانلود"}
                      onClick={() => downloadOne(file)}
                    >
                      دانلود
                    </button>
                    <button
                      type="button"
                      className="danger fm-row-btn"
                      disabled={anyBusy || !file.id}
                      title={file.id ? "حذف از سرور" : "فقط روی گوشی — قابل حذف از سرور نیست"}
                      onClick={() => removeOne(file)}
                    >
                      حذف
                    </button>
                  </span>
                </div>
              );
            })
          : null}
      </div>

      {playing && activePublisherId ? (
        <div className="fm-player">
          <div className="fm-player-meta">
            <strong className="mono small">{playing.filename}</strong>
            <button type="button" className="ghost" onClick={() => setPlayingId(null)}>
              بستن
            </button>
          </div>
          <audio
            key={playing.id}
            controls
            autoPlay
            src={Publishers.downloadFileUrl(activePublisherId, playing.id, true)}
          />
        </div>
      ) : null}
    </div>
  );
}

function FolderIcon() {
  return (
    <svg className="fm-icon folder" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2h7.5A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z"
      />
    </svg>
  );
}

function AudioIcon() {
  return (
    <svg className="fm-icon audio" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M9 7.5v9.2a2.7 2.7 0 1 1-1.6-2.47V8.2L19 6.2v8.1a2.7 2.7 0 1 1-1.6-2.47V7.1L9 8.8v-1.3Z"
      />
    </svg>
  );
}
