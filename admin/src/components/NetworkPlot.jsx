import { useEffect, useMemo, useRef } from "react";

const SLOT_COLORS = [
  "#4fd1c5",
  "#7ee0d6",
  "#5b8def",
  "#e6b35a",
  "#ff6b6b",
  "#c084fc",
  "#22d3ee",
  "#f472b6",
];

export default function NetworkPlot({
  telemetry = [],
  height = 180,
  compact = false,
}) {
  const canvasRef = useRef(null);
  const plotHeight = compact ? Math.min(height, 56) : height;

  const series = useMemo(() => {
    const bySlot = new Map();
    for (const point of telemetry) {
      const slot = Number(point.slot ?? 0);
      if (!bySlot.has(slot)) bySlot.set(slot, []);
      bySlot.get(slot).push(point);
    }
    return [...bySlot.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([slot, points]) => ({
        slot,
        points: points.slice(compact ? -48 : -90),
        color: SLOT_COLORS[slot % SLOT_COLORS.length],
      }));
  }, [telemetry, compact]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || 640;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(plotHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, plotHeight);

    const styles = getComputedStyle(document.documentElement);
    const muted = styles.getPropertyValue("--muted").trim() || "#8aa399";
    const line = styles.getPropertyValue("--line").trim() || "rgba(126,180,160,0.18)";
    const ink = styles.getPropertyValue("--ink").trim() || "#e8f2ee";
    const accent = styles.getPropertyValue("--accent").trim() || "#4fd1c5";

    // Soft fill background for compact sparkline look
    if (compact) {
      const bg = ctx.createLinearGradient(0, 0, 0, plotHeight);
      bg.addColorStop(0, `${accent}14`);
      bg.addColorStop(1, "transparent");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, plotHeight);
    }

    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    const gridLines = compact ? 2 : 3;
    for (let i = 1; i <= gridLines; i += 1) {
      const y = (plotHeight / (gridLines + 1)) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    const allPoints = series.flatMap((s) => s.points);
    if (allPoints.length < 2) {
      ctx.fillStyle = muted;
      ctx.font = compact
        ? "10px Vazirmatn, Tahoma, sans-serif"
        : "13px Vazirmatn, Tahoma, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        compact ? "شبکه…" : "در انتظار داده شبکه…",
        width / 2,
        plotHeight / 2 + 4,
      );
      return;
    }

    const maxBitrate = Math.max(
      32,
      ...allPoints.map((p) => Number(p.bitrateKbps) || 0),
    );
    const pad = compact ? 4 : 8;
    const topPad = compact ? 14 : 8;

    for (const s of series) {
      if (s.points.length < 2) continue;

      // Area fill under curve in compact mode
      if (compact) {
        ctx.beginPath();
        s.points.forEach((p, i) => {
          const x =
            pad + ((width - pad * 2) * i) / Math.max(1, s.points.length - 1);
          const y =
            plotHeight -
            pad -
            ((Number(p.bitrateKbps) || 0) / maxBitrate) *
              (plotHeight - pad - topPad);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        const lastX =
          pad +
          ((width - pad * 2) * (s.points.length - 1)) /
            Math.max(1, s.points.length - 1);
        ctx.lineTo(lastX, plotHeight - pad);
        ctx.lineTo(pad, plotHeight - pad);
        ctx.closePath();
        const fill = ctx.createLinearGradient(0, 0, 0, plotHeight);
        fill.addColorStop(0, `${s.color}55`);
        fill.addColorStop(1, `${s.color}00`);
        ctx.fillStyle = fill;
        ctx.fill();
      }

      ctx.strokeStyle = s.color;
      ctx.lineWidth = compact ? 1.5 : 2;
      ctx.lineJoin = "round";
      ctx.beginPath();
      s.points.forEach((p, i) => {
        const x =
          pad + ((width - pad * 2) * i) / Math.max(1, s.points.length - 1);
        const y =
          plotHeight -
          pad -
          ((Number(p.bitrateKbps) || 0) / maxBitrate) *
            (plotHeight - pad - topPad);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    ctx.fillStyle = muted;
    ctx.font = compact
      ? "9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
      : "11px Vazirmatn, Tahoma, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`${Math.round(maxBitrate)} kbps`, 4, compact ? 10 : 14);

    if (!compact) {
      let lx = width - 8;
      ctx.textAlign = "right";
      for (const s of series) {
        const label = `اسلات ${s.slot}`;
        ctx.fillStyle = s.color;
        ctx.fillText(label, lx, 14);
        lx -= ctx.measureText(label).width + 14;
      }
    }

    const last = allPoints[allPoints.length - 1];
    if (last && Number(last.rttMs) > 0) {
      ctx.fillStyle = ink;
      ctx.textAlign = compact ? "right" : "left";
      const rtt = `RTT ${Math.round(last.rttMs)} ms`;
      if (compact) {
        ctx.fillText(rtt, width - 4, 10);
      } else {
        ctx.fillText(rtt, 6, plotHeight - 8);
      }
    }
  }, [series, plotHeight, compact]);

  return (
    <div className={`network-plot${compact ? " compact" : ""}`}>
      <canvas ref={canvasRef} style={{ width: "100%", height: plotHeight }} />
    </div>
  );
}
