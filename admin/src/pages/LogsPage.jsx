import { useCallback, useEffect, useState } from "react";
import { Audit } from "../api.js";
import { formatDateTime } from "../formatDate.js";

const PAGE_SIZE = 50;

const CATEGORIES = [
  { id: "", label: "همه دسته‌ها" },
  { id: "system", label: "سامانه" },
  { id: "auth", label: "ورود" },
  { id: "session", label: "نشست" },
  { id: "user", label: "کاربر" },
  { id: "publisher", label: "ناشر" },
  { id: "stream", label: "استریم" },
  { id: "device", label: "دستگاه" },
  { id: "file", label: "فایل" },
  { id: "stt", label: "گفتار" },
  { id: "security", label: "امنیت" },
];

const OUTCOMES = [
  { id: "", label: "همه نتایج" },
  { id: "success", label: "موفق" },
  { id: "failure", label: "ناموفق" },
  { id: "denied", label: "رد شده" },
];

function outcomeLabel(outcome) {
  if (outcome === "success") return "موفق";
  if (outcome === "failure") return "ناموفق";
  if (outcome === "denied") return "رد شده";
  return outcome || "—";
}

function categoryLabel(category) {
  return CATEGORIES.find((item) => item.id === category)?.label || category || "—";
}

export default function LogsPage({ loginsOnly = false }) {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [category, setCategory] = useState("");
  const [outcome, setOutcome] = useState("");
  const [actor, setActor] = useState("");
  const [ip, setIp] = useState("");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const params = {
        limit: PAGE_SIZE,
        offset,
        outcome,
        actor,
        ip,
        q,
        ...(loginsOnly ? {} : { category }),
      };
      const data = loginsOnly ? await Audit.logins(params) : await Audit.logs(params);
      setLogs(data.logs || []);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, [actor, category, ip, loginsOnly, offset, outcome, q]);

  useEffect(() => {
    refresh();
    // Text filters apply on submit; category/outcome/page refresh immediately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, loginsOnly, offset, outcome]);

  function applyFilters(e) {
    e.preventDefault();
    if (offset !== 0) {
      setOffset(0);
      return;
    }
    refresh();
  }

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <main className="page">
      <header className="page-header">
        <div>
          <h1>{loginsOnly ? "تلاش‌های ورود" : "گزارش‌ها"}</h1>
          <p className="muted small" style={{ margin: "0.35rem 0 0" }}>
            {loginsOnly
              ? "ورود موفق و ناموفق به پنل، همراه با IP و مشخصات دستگاه."
              : "رویدادهای سامانه، ورود، دستگاه‌ها و تمام اقدامات مدیریتی."}
          </p>
        </div>
        <div className="page-header-actions">
          <span className="status-pill">
            {total.toLocaleString("fa-IR")} رویداد
          </span>
        </div>
      </header>

      <section className="panel">
        <form className="audit-filters" onSubmit={applyFilters}>
          {loginsOnly ? null : (
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              {CATEGORIES.map((item) => (
                <option key={item.id || "all"} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          )}
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {OUTCOMES.map((item) => (
              <option key={item.id || "all"} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <input
            placeholder="کاربر"
            value={actor}
            onChange={(e) => setActor(e.target.value)}
          />
          <input
            placeholder="IP"
            value={ip}
            onChange={(e) => setIp(e.target.value)}
          />
          <input
            placeholder="جستجو"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button type="submit" disabled={busy}>
            اعمال فیلتر
          </button>
        </form>

        {error ? <p className="error">{error}</p> : null}

        <div className="table">
          {logs.length === 0 ? (
            <p className="muted">{busy ? "در حال بارگذاری…" : "رویدادی ثبت نشده است."}</p>
          ) : (
            logs.map((log) => {
              const open = openId === log.id;
              return (
                <article key={log.id} className={`row audit-row${open ? " is-open" : ""}`}>
                  <button
                    type="button"
                    className="audit-row-main"
                    onClick={() => setOpenId(open ? null : log.id)}
                  >
                    <div className="row-title">
                      <strong>{log.message || log.action}</strong>
                      <span className={`tag outcome-${log.outcome || "success"}`}>
                        {outcomeLabel(log.outcome)}
                      </span>
                      <span className="tag">{categoryLabel(log.category)}</span>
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
                    {loginsOnly && log.details?.reason ? (
                      <p className="muted small">علت: {String(log.details.reason)}</p>
                    ) : null}
                    {open ? (
                      <pre className="audit-details">
                        {JSON.stringify(
                          {
                            action: log.action,
                            resource: log.resourceName || log.resourceId,
                            userAgent: log.userAgent,
                            details: log.details,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    ) : null}
                  </button>
                </article>
              );
            })
          )}
        </div>

        <div className="audit-pager">
          <button
            type="button"
            className="ghost"
            disabled={offset <= 0 || busy}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            قبلی
          </button>
          <span className="muted small">
            صفحه {page.toLocaleString("fa-IR")} از {pages.toLocaleString("fa-IR")}
          </span>
          <button
            type="button"
            className="ghost"
            disabled={offset + PAGE_SIZE >= total || busy}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            بعدی
          </button>
        </div>
      </section>
    </main>
  );
}
