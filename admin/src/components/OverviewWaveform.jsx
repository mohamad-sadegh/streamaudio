import { useEffect, useRef } from "react";

/**
 * Decorative waveform for Overview — amplitude scales with concurrent count.
 * Not connected to WHEP/audio (listen stays on manage page).
 */
export default function OverviewWaveform({ concurrent = 0 }) {
  const canvasRef = useRef(null);
  const rafRef = useRef(0);
  const concurrentRef = useRef(concurrent);

  useEffect(() => {
    concurrentRef.current = concurrent;
  }, [concurrent]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const ctx = canvas.getContext("2d");

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      canvas.width = Math.floor(rect.width * devicePixelRatio);
      canvas.height = Math.floor(rect.height * devicePixelRatio);
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    };

    const accent = () =>
      getComputedStyle(document.documentElement)
        .getPropertyValue("--accent")
        .trim() || "#4fd1c5";

    const draw = () => {
      const width = canvas.clientWidth || 1;
      const height = canvas.clientHeight || 1;
      ctx.clearRect(0, 0, width, height);

      const n = concurrentRef.current;
      const energy = n <= 0 ? 0.08 : Math.min(1, 0.25 + n * 0.12);
      const color = accent();
      const mid = height / 2;
      const t = Date.now() / 1000;

      const points = [];
      for (let x = 0; x <= width; x += 2) {
        const nx = x / width;
        const wave =
          Math.sin(nx * Math.PI * 6 + t * 2.2) * 0.45 +
          Math.sin(nx * Math.PI * 13 - t * 3.1) * 0.3 +
          Math.sin(nx * Math.PI * 23 + t * 1.4) * 0.15;
        points.push([x, mid + wave * mid * energy * 0.92]);
      }

      ctx.beginPath();
      points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.lineTo(width, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, 0, 0, height);
      g.addColorStop(0, `${color}33`);
      g.addColorStop(1, `${color}00`);
      ctx.fillStyle = g;
      ctx.fill();

      ctx.beginPath();
      points.forEach(([x, y], i) => {
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      rafRef.current = requestAnimationFrame(draw);
    };

    resize();
    window.addEventListener("resize", resize);
    draw();

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return (
    <div className="overview-waveform">
      <canvas ref={canvasRef} aria-hidden />
    </div>
  );
}
