import { useCallback, useEffect, useMemo, useState } from "react";
import { Publishers } from "../api.js";
import { formatDateTime, formatTime } from "../formatDate.js";

const TEHRAN = "Asia/Tehran";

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

export default function FileManager({ publisherId = null }) {
  const locked = Boolean(publisherId);
  const [library, setLibrary] = useState([]);
  const [files, setFiles] = useState([]);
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
      return;
    }
    const data = await Publishers.listFiles(activePublisherId);
    setFiles(data.files || []);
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
      .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
  }, [files, day]);

  const filteredPublishers = library.filter((item) =>
    matches(`${publisherTitle(item)} ${item.username}`, query),
  );
  const filteredDays = days.filter((item) => matches(dayLabel(item.key), query));
  const filteredFiles = visibleFiles.filter((file) => matches(file.filename, query));

  const selectedFiles = visibleFiles.filter((file) => selected.includes(file.id));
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

  function toggleFile(id, additive) {
    setSelected((current) => {
      if (additive) {
        return current.includes(id)
          ? current.filter((item) => item !== id)
          : [...current, id];
      }
      return current.length === 1 && current[0] === id ? [] : [id];
    });
  }

  function playFile(file) {
    if (!activePublisherId || !file) return;
    setPlayingId(file.id);
    setSelected([file.id]);
  }

  function downloadFiles(list) {
    if (!activePublisherId) return;
    for (const file of list) {
      const link = document.createElement("a");
      link.href = Publishers.downloadFileUrl(activePublisherId, file.id);
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  }

  async function removeFiles(list) {
    if (!activePublisherId || list.length === 0) return;
    const label =
      list.length === 1
        ? "این فایل حذف شود؟"
        : `${list.length.toLocaleString("fa-IR")} فایل حذف شوند؟`;
    if (!confirm(label)) return;
    setBusy(true);
    setError("");
    try {
      for (const file of list) {
        await Publishers.deleteFile(activePublisherId, file.id);
      }
      if (list.some((file) => file.id === playingId)) setPlayingId(null);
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

  return (
    <div className="fm">
      <p className="muted small fm-hint">
        فایل روی گوشی رمزشده می‌ماند. پخش و دانلود همین‌جا آن را باز می‌کند.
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

      {selectedFiles.length > 0 ? (
        <div className="fm-actions">
          <span className="muted small">
            {selectedFiles.length.toLocaleString("fa-IR")} مورد انتخاب شده
          </span>
          <button
            type="button"
            className="ghost"
            disabled={busy || selectedFiles.length !== 1}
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
            disabled={busy}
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
          <p className="muted fm-empty">هنوز فایلی آپلود نشده است.</p>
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
              const on = selected.includes(file.id);
              return (
                <div
                  key={file.id}
                  className={`fm-row file${on ? " selected" : ""}`}
                  role="listitem"
                  onClick={() => toggleFile(file.id, false)}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleFile(file.id, true)}
                    aria-label={file.filename}
                  />
                  <AudioIcon />
                  <span className="fm-name">
                    <span className="mono">{file.filename}</span>
                    <span className="muted small fm-sub">
                      {formatTime(file.startedAt)} – {formatTime(file.endedAt)}
                      {file.encrypted ? " · رمزشده" : ""}
                    </span>
                  </span>
                  <span className="fm-meta muted small">
                    {formatBytes(file.sizeBytes)}
                    <span className="fm-sub">{formatDateTime(file.uploadedAt)}</span>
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
