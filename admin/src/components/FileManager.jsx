import { useCallback, useEffect, useMemo, useState } from "react";
import { Publishers } from "../api.js";
import { formatDateTime, formatTime } from "../formatDate.js";

const TEHRAN = "Asia/Tehran";
const FETCH_POLL_MS = 1500;
const FETCH_TIMEOUT_MS = 120_000;

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v.toLocaleString("fa-IR")} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}

function tehranDayKey(value, filename) {
  const d = value ? new Date(value) : null;
  if (d && !Number.isNaN(d.getTime())) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: TEHRAN,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  }
  const match = String(filename || "").match(/_(\d{4}-\d{2}-\d{2})_/);
  return match ? match[1] : "";
}

function dayLabel(key) {
  if (!key) return "بدون تاریخ";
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

function locationLabel(file) {
  if (file?.inProgress) return "در حال ضبط";
  const loc = file?.location || (file?.onServer ? (file?.onPhone ? "both" : "server") : "phone");
  if (loc === "both") return "هر دو";
  if (loc === "phone") return "روی گوشی";
  return "روی سرور";
}

function fileKey(file) {
  return file.id || `phone:${file.phoneFilename || file.filename}`;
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

  function playFile(file) {
    if (!activePublisherId || !file?.id) return;
    setPlayingId(file.id);
    setSelected([fileKey(file)]);
  }

  function triggerDownload(fileId) {
    if (!activePublisherId || !fileId) return;
    const link = document.createElement("a");
    link.href = Publishers.downloadFileUrl(activePublisherId, fileId);
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function waitUntilOnServer(logicalNames) {
    const wanted = new Set(logicalNames.map((n) => String(n).replace(/\.sae$/i, "")));
    const deadline = Date.now() + FETCH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const data = await Publishers.listFiles(activePublisherId);
      setFiles(data.files || []);
      setDeviceConnected(Boolean(data.deviceConnected));
      setPhoneReportedAt(data.phoneReportedAt ?? null);
      const ready = (data.files || []).filter(
        (f) => wanted.has(String(f.filename || "").replace(/\.sae$/i, "")) && f.id,
      );
      if (ready.length >= wanted.size) return ready;
      if (!data.deviceConnected) {
        throw new Error("دستگاه قطع شد؛ دریافت فایل کامل نشد");
      }
      await sleep(FETCH_POLL_MS);
    }
    throw new Error("زمان دریافت فایل از گوشی به پایان رسید");
  }

  async function downloadFiles(list) {
    if (!activePublisherId || list.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const onServer = list.filter((f) => f.id);
      const phoneOnly = list.filter((f) => !f.id && (f.onPhone || f.location === "phone"));
      for (const file of onServer) {
        triggerDownload(file.id);
      }
      if (phoneOnly.length > 0) {
        if (!deviceConnected) {
          throw new Error("برای دانلود از گوشی، دستگاه باید آنلاین باشد");
        }
        const names = phoneOnly.map((f) => f.phoneFilename || f.filename).filter(Boolean);
        await Publishers.fetchFiles(activePublisherId, names);
        const ready = await waitUntilOnServer(
          phoneOnly.map((f) => f.filename || f.phoneFilename),
        );
        for (const file of ready) {
          triggerDownload(file.id);
        }
      }
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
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
  const canPlay =
    selectedFiles.length === 1 && Boolean(selectedFiles[0]?.id);
  const canDelete = selectedFiles.some((f) => f.id);

  return (
    <div className="fm">
      <p className="muted small fm-hint">
        فایل‌های روی سرور و موجود روی گوشی (آنلاین). دانلود از گوشی ابتدا آن را همگام
        می‌کند؛ پخش فقط برای فایل‌های روی سرور است.
      </p>
      <div className="fm-toolbar">
        <button type="button" className="ghost" onClick={goUp} disabled={!canGoUp || busy}>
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
            disabled={busy || !deviceConnected}
            title={deviceConnected ? "همگام‌سازی فوری با گوشی" : "دستگاه آنلاین نیست"}
            onClick={() => syncNow()}
          >
            همگام‌سازی
          </button>
        ) : null}
        <button
          type="button"
          className="ghost"
          disabled={busy}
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

      {selectedFiles.length > 0 ? (
        <div className="fm-actions">
          <span className="muted small">
            {selectedFiles.length.toLocaleString("fa-IR")} مورد انتخاب شده
          </span>
          <button
            type="button"
            className="ghost"
            disabled={busy || !canPlay}
            onClick={() => playFile(selectedFiles[0])}
          >
            پخش
          </button>
          <button
            type="button"
            className="ghost"
            disabled={busy}
            onClick={() => downloadFiles(selectedFiles)}
          >
            دانلود
          </button>
          <button
            type="button"
            className="danger"
            disabled={busy || !canDelete}
            onClick={() => removeFiles(selectedFiles)}
          >
            حذف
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
                  <span className="fm-name">
                    <span className="mono">{file.filename}</span>
                    <span className="muted small fm-sub">
                      {file.inProgress
                        ? "بخش فعال روی گوشی"
                        : file.startedAt || file.endedAt
                          ? `${formatTime(file.startedAt)} – ${formatTime(file.endedAt)}`
                          : "فقط روی گوشی"}
                      {file.encrypted ? " · رمزشده" : ""}
                    </span>
                  </span>
                  <span
                    className={`fm-badge loc-${
                      file.inProgress ? "progress" : file.location || "server"
                    }`}
                  >
                    {locationLabel(file)}
                  </span>
                  <span className="fm-meta muted small">
                    {formatBytes(file.sizeBytes)}
                    {file.uploadedAt ? (
                      <span className="fm-sub">{formatDateTime(file.uploadedAt)}</span>
                    ) : null}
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
