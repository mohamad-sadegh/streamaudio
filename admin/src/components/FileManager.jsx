import { useCallback, useEffect, useMemo, useState } from "react";
import { Publishers } from "../api.js";
import { formatDateTime } from "../formatDate.js";

const TEHRAN = "Asia/Tehran";
const FETCH_POLL_MS = 1500;
const FETCH_TIMEOUT_MS = 120_000;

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
    return `${m.year}.${m.month}.${m.day}`;
  } catch {
    return "";
  }
}

function tehranDayKey(value, filename) {
  const d = value ? new Date(value) : null;
  if (d && !Number.isNaN(d.getTime())) {
    const key = jalaliFileDay(d);
    if (key) return key;
  }
  const jalali = String(filename || "").match(/_(\d{2}\.\d{2}\.\d{2})_/);
  if (jalali) return jalali[1];
  const legacy = String(filename || "").match(/_(\d{4}-\d{2}-\d{2})_/);
  if (legacy) {
    const gd = new Date(`${legacy[1]}T12:00:00+03:30`);
    if (!Number.isNaN(gd.getTime())) {
      const key = jalaliFileDay(gd);
      if (key) return key;
    }
    return legacy[1];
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
    const monthName = JALALI_MONTHS[jm - 1] || String(jm);
    const fa = (n) => Number(n).toLocaleString("fa-IR", { useGrouping: false });
    return `${fa(jd)} ${monthName} ${fa(1400 + yy)}`;
  }
  const d = new Date(`${key}T12:00:00+03:30`);
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      calendar: "persian",
      timeZone: TEHRAN,
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(d);
  } catch {
    return key;
  }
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

function logicalName(file) {
  return String(file?.filename || file?.phoneFilename || "").replace(/\.sae$/i, "");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
      const key = tehranDayKey(file.startedAt, file.filename);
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
      .filter((file) => tehranDayKey(file.startedAt, file.filename) === day)
      .sort((a, b) =>
        String(b.startedAt || b.filename || "").localeCompare(
          String(a.startedAt || a.filename || ""),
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

  async function waitUntilOnServer(logicalNames) {
    const wanted = new Set(
      logicalNames.map((n) => String(n || "").replace(/\.sae$/i, "")).filter(Boolean),
    );
    if (wanted.size === 0) return [];
    const deadline = Date.now() + FETCH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const data = await Publishers.listFiles(activePublisherId);
      setFiles(data.files || []);
      setDeviceConnected(Boolean(data.deviceConnected));
      setPhoneReportedAt(data.phoneReportedAt ?? null);
      const ready = (data.files || []).filter(
        (f) => wanted.has(logicalName(f)) && f.id,
      );
      if (ready.length >= wanted.size) return ready;
      if (!data.deviceConnected) {
        throw new Error("دستگاه قطع شد؛ دریافت فایل کامل نشد");
      }
      await sleep(FETCH_POLL_MS);
    }
    throw new Error("زمان دریافت فایل از گوشی به پایان رسید");
  }

  /** Ensure files exist on server (fetch from phone when needed). Returns files with ids. */
  async function ensureOnServer(list) {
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

    const names = needFetch
      .map((f) => f.phoneFilename || f.filename)
      .filter(Boolean);
    if (names.length === 0) {
      throw new Error("نام فایل برای دریافت از گوشی مشخص نیست");
    }

    await Publishers.fetchFiles(activePublisherId, names);
    const ready = await waitUntilOnServer(
      needFetch.map((f) => f.filename || f.phoneFilename),
    );
    const byLogical = new Map(ready.map((f) => [logicalName(f), f]));
    return [
      ...already,
      ...needFetch.map((f) => byLogical.get(logicalName(f))).filter(Boolean),
    ];
  }

  async function triggerDownload(fileId, filename) {
    if (!activePublisherId || !fileId) return;
    const url = Publishers.downloadFileUrl(activePublisherId, fileId);
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) {
      throw new Error(`دانلود ناموفق بود (${res.status})`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename || "recording.m4a";
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
  }

  async function downloadFiles(list) {
    if (!activePublisherId || list.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const ready = await ensureOnServer(list);
      for (const file of ready) {
        await triggerDownload(file.id, file.filename);
        await sleep(250);
      }
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function playFile(file) {
    if (!activePublisherId || !file) return;
    const key = fileKey(file);
    setRowBusy(key);
    setError("");
    try {
      const [ready] = await ensureOnServer([file]);
      if (!ready?.id) throw new Error("فایل برای پخش آماده نشد");
      setPlayingId(ready.id);
      setSelected([fileKey(ready)]);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setRowBusy(null);
    }
  }

  async function downloadOne(file) {
    if (!activePublisherId || !file) return;
    const key = fileKey(file);
    setRowBusy(key);
    setError("");
    try {
      const [ready] = await ensureOnServer([file]);
      if (!ready?.id) throw new Error("فایل برای دانلود آماده نشد");
      await triggerDownload(ready.id, ready.filename);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setRowBusy(null);
    }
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

  async function removeFiles(list) {
    if (!activePublisherId || list.length === 0) return;
    const deletable = list.filter((f) => f.id);
    if (deletable.length === 0) {
      setError("فقط فایل‌های روی سرور را می‌توان حذف کرد");
      return;
    }
    const label =
      deletable.length === 1
        ? "این فایل از سرور حذف شود؟"
        : `${deletable.length.toLocaleString("fa-IR")} فایل از سرور حذف شوند؟`;
    if (!confirm(label)) return;
    setBusy(true);
    setError("");
    try {
      for (const file of deletable) {
        await Publishers.deleteFile(activePublisherId, file.id);
      }
      if (deletable.some((file) => file.id === playingId)) setPlayingId(null);
      setSelected([]);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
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
          ? filteredDays.map((item) => (
              <button
                key={item.key || "none"}
                type="button"
                className="fm-row"
                onClick={() => openDay(item.key)}
              >
                <FolderIcon />
                <span className="fm-name">{dayLabel(item.key)}</span>
                <span className="fm-meta muted small">
                  {item.count.toLocaleString("fa-IR")} فایل · {formatBytes(item.bytes)}
                </span>
              </button>
            ))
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
