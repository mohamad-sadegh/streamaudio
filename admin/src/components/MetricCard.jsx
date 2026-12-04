export default function MetricCard({
  label,
  value,
  hint,
  hintTone,
  highlight = false,
}) {
  return (
    <article className={`metric-card${highlight ? " highlight" : ""}`}>
      <p className="metric-label">{label}</p>
      <p className="metric-value">{value}</p>
      {hint ? (
        <p className={`metric-hint${hintTone ? ` ${hintTone}` : ""}`}>{hint}</p>
      ) : null}
    </article>
  );
}
