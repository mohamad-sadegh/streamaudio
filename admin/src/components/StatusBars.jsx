export function ModeBars({ items }) {
  const max = Math.max(1, ...items.map((i) => i.value));

  return (
    <div className="mode-bars" role="img" aria-label="توزیع حالت‌ها">
      {items.map((item) => {
        const pct = Math.round((item.value / max) * 100);
        return (
          <div key={item.id} className="mode-bar">
            <p className="mode-bar-value">{item.value}</p>
            <div
              className={`mode-bar-fill${item.tone === "warn" ? " warn" : ""}`}
              style={{ height: `${Math.max(4, pct)}%` }}
            />
            <p className="mode-bar-label">{item.label}</p>
          </div>
        );
      })}
    </div>
  );
}

export function StatusBars({ items }) {
  const total = Math.max(1, items.reduce((sum, i) => sum + i.value, 0));

  return (
    <div className="status-bars">
      {items.map((item) => {
        const pct = Math.round((item.value / total) * 1000) / 10;
        return (
          <div key={item.id} className="status-bar-row">
            <div className="status-bar-top">
              <span>{item.label}</span>
              <span>
                {item.value} · {pct}%
              </span>
            </div>
            <div className="status-bar-track">
              <div
                className={`status-bar-fill${item.tone ? ` ${item.tone}` : ""}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
