import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Publishers } from "../api.js";
import MetricCard from "../components/MetricCard.jsx";
import OverviewWaveform from "../components/OverviewWaveform.jsx";
import { ModeBars, StatusBars } from "../components/StatusBars.jsx";

const MODE_LABELS = {
  idle: "آماده",
  streaming: "استریم",
  recording: "ضبط",
  both: "استریم+ضبط",
};

function modeLabel(mode) {
  return MODE_LABELS[mode] || mode || "آماده";
}

function isStreamingMode(mode) {
  return mode === "streaming" || mode === "both";
}

function formatWhen(value) {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleTimeString("fa-IR", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "—";
  }
}

function publisherStatus(pub) {
  if (!pub.enabled) {
    return { id: "disabled", label: "غیرفعال", className: "degraded" };
  }
  if (pub.deviceLastError) {
    return { id: "error", label: "خطا", className: "degraded" };
  }
  if (isStreamingMode(pub.actualMode) || pub.online) {
    return { id: "streaming", label: "در حال استریم", className: "streaming" };
  }
  if (pub.deviceConnected) {
    return { id: "ready", label: "آماده", className: "complete" };
  }
  return { id: "offline", label: "آفلاین", className: "complete" };
}

export default function OverviewPage() {
  const [publishers, setPublishers] = useState([]);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const data = await Publishers.list();
    setPublishers(data.publishers || []);
  }, []);

  useEffect(() => {
    refresh().catch((err) => setError(err.message));
    const t = setInterval(() => {
      refresh().catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [refresh]);

  const stats = useMemo(() => {
    const total = publishers.length;
    const online = publishers.filter((p) => p.online).length;
    const connected = publishers.filter((p) => p.deviceConnected).length;
    const streaming = publishers.filter(
      (p) => isStreamingMode(p.actualMode) || p.online,
    ).length;
    const enabled = publishers.filter((p) => p.enabled).length;
    const withError = publishers.filter((p) => p.deviceLastError).length;
    const offline = publishers.filter(
      (p) => p.enabled && !p.online && !p.deviceConnected,
    ).length;
    const disabled = publishers.filter((p) => !p.enabled).length;

    const modes = { idle: 0, streaming: 0, recording: 0, both: 0 };
    for (const p of publishers) {
      const m = p.actualMode || "idle";
      if (m in modes) modes[m] += 1;
      else modes.idle += 1;
    }

    return {
      total,
      online,
      connected,
      streaming,
      enabled,
      withError,
      offline,
      disabled,
      modes,
    };
  }, [publishers]);

  const recent = useMemo(() => {
    return [...publishers]
      .sort((a, b) => {
        const ta = Date.parse(a.deviceLastSeenAt || a.updatedAt || 0) || 0;
        const tb = Date.parse(b.deviceLastSeenAt || b.updatedAt || 0) || 0;
        return tb - ta;
      })
      .slice(0, 8);
  }, [publishers]);

  const modeItems = [
    { id: "idle", label: "آماده", value: stats.modes.idle },
    { id: "streaming", label: "استریم", value: stats.modes.streaming },
    { id: "recording", label: "ضبط", value: stats.modes.recording },
    { id: "both", label: "هر دو", value: stats.modes.both, tone: "warn" },
  ];

  const statusItems = [
    { id: "online", label: "آنلاین", value: stats.online },
    {
      id: "offline",
      label: "آفلاین",
      value: stats.offline,
      tone: "muted",
    },
    {
      id: "disabled",
      label: "غیرفعال",
      value: stats.disabled,
      tone: "muted",
    },
    {
      id: "error",
      label: "خطا",
      value: stats.withError,
      tone: "danger",
    },
  ];

  const sampleOnline = publishers.find((p) => p.online) || publishers[0];

  return (
    <main className="page overview-page">
      <header className="page-header">
        <h1>نمای کلی</h1>
        <div className="page-header-actions">
          <span className="status-pill">
            <span className="dot on" />
            عملیاتی
          </span>
          <Link className="btn-link" to="/publishers">
            مدیریت ناشران
          </Link>
        </div>
      </header>

      {error ? <p className="error">{error}</p> : null}

      <section className="overview-metrics" aria-label="شاخص‌ها">
        <MetricCard
          label="ناشران"
          value={stats.total.toLocaleString("fa-IR")}
          hint={`${stats.enabled.toLocaleString("fa-IR")} فعال`}
        />
        <MetricCard
          label="آنلاین روی مدیا"
          value={stats.online.toLocaleString("fa-IR")}
          hint="مسیر زنده MediaMTX"
          hintTone={stats.online > 0 ? "up" : undefined}
        />
        <MetricCard
          label="دستگاه متصل"
          value={stats.connected.toLocaleString("fa-IR")}
          hint="سرویس کنترل گوشی"
          highlight
        />
        <MetricCard
          label="در حال استریم"
          value={stats.streaming.toLocaleString("fa-IR")}
          hint={
            stats.withError > 0
              ? `${stats.withError.toLocaleString("fa-IR")} با خطا`
              : "بدون خطای دستگاه"
          }
          hintTone={stats.withError > 0 ? "down" : "up"}
        />
      </section>

      <section className="overview-live" aria-label="خروجی زنده">
        <div className="overview-live-head">
          <h2 className="overview-live-title">
            خروجی زنده —{" "}
            <span className="mono">
              {stats.online.toLocaleString("en-US")} CONCURRENT
            </span>
          </h2>
          <p className="overview-live-meta">
            {sampleOnline
              ? `${sampleOnline.username} · ${sampleOnline.streamPath || "—"} · ${modeLabel(sampleOnline.actualMode)}`
              : "no publishers yet"}
          </p>
        </div>
        <OverviewWaveform concurrent={stats.online || stats.streaming} />
        <p className="overview-live-note">
          موج نمایشی بر اساس تعداد آنلاین — شنیدن واقعی از صفحهٔ مدیریت هر ناشر.
        </p>
      </section>

      <section className="overview-split">
        <article className="overview-card">
          <h2>ترکیب حالت‌ها</h2>
          <ModeBars items={modeItems} />
        </article>
        <article className="overview-card">
          <h2>وضعیت ناشران</h2>
          <StatusBars items={statusItems} />
        </article>
      </section>

      <section className="overview-table-wrap">
        <div className="overview-table-head">
          <h2>ناشران اخیر</h2>
          <Link className="muted small" to="/publishers">
            مشاهده همه
          </Link>
        </div>

        {recent.length === 0 ? (
          <p className="muted">هنوز ناشری نیست.</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="overview-table">
              <thead>
                <tr>
                  <th>ناشر</th>
                  <th>مسیر</th>
                  <th>حالت</th>
                  <th>وضعیت</th>
                  <th>آخرین فعالیت</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((pub) => {
                  const status = publisherStatus(pub);
                  return (
                    <tr key={pub.id}>
                      <td>
                        <Link to={`/publishers/${pub.id}`}>{pub.username}</Link>
                        {pub.label ? (
                          <span className="tag" style={{ marginInlineStart: "0.4rem" }}>
                            {pub.label}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <code className="mono muted">{pub.streamPath || "—"}</code>
                      </td>
                      <td>{modeLabel(pub.actualMode)}</td>
                      <td>
                        <span className={`status-cell ${status.className}`}>
                          <span className="dot" />
                          {status.label}
                        </span>
                      </td>
                      <td className="muted">
                        {formatWhen(pub.deviceLastSeenAt || pub.updatedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
