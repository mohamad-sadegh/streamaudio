import { useEffect, useRef } from "react";

/**
 * Spectrum bars. Prefer a shared `analyser` from the listen EQ graph so we do not
 * open a second AudioContext on the same MediaStream.
 */
export default function AudioVisualizer({
  stream,
  analyser: externalAnalyser = null,
  active,
  compact = false,
}) {
  const canvasRef = useRef(null);
  const rafRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const ctx = canvas.getContext("2d");
    let analyser = null;
    let source = null;
    let audioCtx = null;
    let data = null;
    let ownsContext = false;

    const size = () => ({
      width: canvas.clientWidth || 1,
      height: canvas.clientHeight || 1,
    });

    const readAccent = () => {
      const styles = getComputedStyle(document.documentElement);
      return {
        accent: styles.getPropertyValue("--accent").trim() || "#4fd1c5",
        accent2: styles.getPropertyValue("--accent-2").trim() || "#7ee0d6",
      };
    };

    const drawIdle = () => {
      const { width, height } = size();
      ctx.clearRect(0, 0, width, height);
      const { accent } = readAccent();
      const bars = 48;
      const gap = 4;
      const barW = (width - gap * (bars - 1)) / bars;
      for (let i = 0; i < bars; i++) {
        const h = 4 + Math.sin(Date.now() / 600 + i * 0.2) * 2;
        const x = i * (barW + gap);
        const y = (height - h) / 2;
        ctx.fillStyle = `${accent}40`;
        ctx.fillRect(x, y, barW, h);
      }
      rafRef.current = requestAnimationFrame(drawIdle);
    };

    const drawLive = () => {
      const { width, height } = size();
      analyser.getByteFrequencyData(data);
      ctx.clearRect(0, 0, width, height);
      const { accent, accent2 } = readAccent();

      const bars = 64;
      const step = Math.floor(data.length / bars);
      const gap = 3;
      const barW = (width - gap * (bars - 1)) / bars;

      for (let i = 0; i < bars; i++) {
        const v = data[i * step] / 255;
        const h = Math.max(3, v * height * 0.92);
        const x = i * (barW + gap);
        const y = (height - h) / 2;
        const g = ctx.createLinearGradient(0, y, 0, y + h);
        g.addColorStop(0, accent2);
        g.addColorStop(0.5, accent);
        g.addColorStop(1, "#1a6b5c");
        ctx.fillStyle = g;
        ctx.fillRect(x, y, barW, h);
      }
      rafRef.current = requestAnimationFrame(drawLive);
    };

    const resize = () => {
      const rect = canvas.parentElement.getBoundingClientRect();
      canvas.width = Math.floor(rect.width * devicePixelRatio);
      canvas.height = Math.floor(rect.height * devicePixelRatio);
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
    };

    resize();
    window.addEventListener("resize", resize);

    if (active && externalAnalyser) {
      analyser = externalAnalyser;
      data = new Uint8Array(analyser.frequencyBinCount);
      drawLive();
    } else if (active && stream) {
      audioCtx = new AudioContext();
      ownsContext = true;
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.75;
      source = audioCtx.createMediaStreamSource(stream);
      source.connect(analyser);
      data = new Uint8Array(analyser.frequencyBinCount);
      drawLive();
    } else {
      drawIdle();
    }

    return () => {
      cancelAnimationFrame(rafRef.current);
      window.removeEventListener("resize", resize);
      try {
        source?.disconnect();
      } catch {
        /* ignore */
      }
      if (ownsContext) {
        try {
          audioCtx?.close();
        } catch {
          /* ignore */
        }
      }
    };
  }, [stream, externalAnalyser, active]);

  return (
    <div className={`visualizer${compact ? " compact" : ""}`}>
      <canvas ref={canvasRef} />
    </div>
  );
}
