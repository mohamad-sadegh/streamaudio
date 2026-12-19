import { useCallback, useEffect, useState } from "react";
import { Audit } from "../api.js";
import { formatDateTime } from "../formatDate.js";

function reasonLabel(reason) {
  if (reason === "login") return "ورود جدید";
  if (reason === "logout") return "خروج";
  if (reason === "password_change") return "تغییر رمز";
  if (reason === "user_deleted") return "حذف کاربر";
  if (reason === "superseded") return "جایگزین شد";
  return reason || "—";
}

export default function DevicesPage() {
  const [sessions, setSessions] = useState([]);
  const [publishers, setPublishers] = useState([]);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const [sessionData, deviceData] = await Promise.all([
        Audit.sessions({ limit: 100 }),
        Audit.devices({ limit: 80 }),
      ]);
      setSessions(sessionData.sessions || []);
      setPublishers(deviceData.publishers || []);
      setHistory(deviceData.history || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const activeSessions = sessions.filter((item) => item.active);

  return (
    <main className="page">
      <header className="page-header">
        <div>
          <h1>دستگاه‌ها</h1>
          <p className="muted small" style={{ margin: "0.35rem 0 0" }}>
            نشست فعال هر حساب مدیر، تاریخچه ورود مرورگرها، و اتصال گوشی‌های ناشر.
          </p>
        </div>
        <div className="page-header-actions">
          <button type="button" className="ghost" onClick={refresh} disabled={busy}>
            تازه‌سازی
          </button>
        </div>
      </header>

      {error ? <p className="error">{error}</p> : null}

      <section className="panel">
        <h2 className="audit-section-title">نشست فعال مدیران</h2>
        <p className="muted small">
          در هر لحظه فقط یک دستگاه برای هر حساب مدیر فعال است. ورود جدید نشست قبلی را باطل می‌کند.
        </p>
        <div className="table">
          {activeSessions.length === 0 ? (
            <p className="muted">نشست فعالی نیست.</p>
          ) : (
            activeSessions.map((item) => (
              <article key={item.id} className="row device-connected">
                <div className="row-main">
                  <div className="row-title">
                    <strong>{item.username}</strong>
                    <span className="tag ok">فعال</span>
                  </div>
                  <p className="muted small">
                    {item.deviceLabel || "دستگاه نامشخص"}
                    {" · "}
                    {item.ip || "IP نامشخص"}
                    {" · آخرین فعالیت "}
                    {formatDateTime(item.lastSeenAt)}
                  </p>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <h2 className="audit-section-title">تاریخچه ورود مدیران</h2>
        <div className="table">
          {sessions.length === 0 ? (
            <p className="muted">سابقه‌ای نیست.</p>
          ) : (
            sessions.map((item) => (
              <article key={item.id} className="row">
                <div className="row-main">
                  <div className="row-title">
                    <strong>{item.username}</strong>
                    <span className={`tag${item.active ? " ok" : ""}`}>
                      {item.active ? "فعال" : "باطل‌شده"}
                    </span>
                  </div>
                  <p className="muted small">
                    {item.deviceLabel || "دستگاه نامشخص"}
                    {" · "}
                    {item.ip || "IP نامشخص"}
                    {" · ورود "}
                    {formatDateTime(item.createdAt)}
                    {item.revokedAt
                      ? ` · پایان ${formatDateTime(item.revokedAt)} (${reasonLabel(item.revokeReason)})`
                      : ""}
                  </p>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <h2 className="audit-section-title">گوشی‌های ناشر</h2>
        <div className="table">
          {publishers.length === 0 ? (
            <p className="muted">ناشری نیست.</p>
          ) : (
            publishers.map((item) => (
              <article
                key={item.id}
                className={`row${item.connected ? " device-connected" : ""}`}
              >
                <div className="row-main">
                  <div className="row-title">
                    <strong>{item.label || item.username}</strong>
                    <span className={`tag${item.connected ? " ok" : ""}`}>
                      {item.connected ? "آنلاین" : "آفلاین"}
                    </span>
                    {item.enabled ? null : <span className="tag">غیرفعال</span>}
                  </div>
                  <p className="muted small">
                    {item.username}
                    {" · آخرین مشاهده "}
                    {item.lastSeenAt ? formatDateTime(item.lastSeenAt) : "—"}
                    {item.lastError ? ` · ${item.lastError}` : ""}
                  </p>
                </div>
              </article>
            ))
          )}
        </div>
      </section>

      <section className="panel">
        <h2 className="audit-section-title">ورود و اتصال دستگاه‌ها</h2>
        <div className="table">
          {history.length === 0 ? (
            <p className="muted">رویداد دستگاهی ثبت نشده است.</p>
          ) : (
            history.map((log) => (
              <article key={log.id} className="row">
                <div className="row-main">
                  <div className="row-title">
                    <strong>{log.message || log.action}</strong>
                    <span className={`tag outcome-${log.outcome || "success"}`}>
                      {log.outcome === "success"
                        ? "موفق"
                        : log.outcome === "denied"
                          ? "رد شده"
                          : "ناموفق"}
                    </span>
                  </div>
                  <p className="muted small">
                    {formatDateTime(log.createdAt)}
                    {" · "}
                    {log.actorName || "ناشناس"}
                    {" · "}
                    {log.ip || "IP نامشخص"}
                    {" · "}
                    {log.deviceLabel || "دستگاه نامشخص"}
                  </p>
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
