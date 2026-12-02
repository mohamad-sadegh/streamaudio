import { useCallback, useEffect, useState } from "react";
import {
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  defaultEqGains,
  loadEqGains,
  saveEqGains,
} from "../eqGraph.js";

/** Multi-band EQ controls; applies to the live graph via `eqRef`. */
export default function EqualizerPanel({ eqRef, enabled = false, graphKey = 0 }) {
  const [gains, setGains] = useState(() => loadEqGains());
  const [bypass, setBypass] = useState(false);

  // Re-apply stored settings when a new filter chain is created.
  useEffect(() => {
    const eq = eqRef?.current;
    if (!eq || !enabled) return;
    eq.setAllGains(gains);
    eq.setBypass(bypass);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on new graph / enable
  }, [eqRef, enabled, graphKey]);

  const persist = useCallback((next) => {
    setGains(next);
    saveEqGains(next);
  }, []);

  function onBandChange(index, value) {
    const db = Number(value);
    const next = gains.map((g, i) => (i === index ? db : g));
    persist(next);
    eqRef?.current?.setBandGain(index, db);
  }

  function onReset() {
    const flat = defaultEqGains();
    persist(flat);
    setBypass(false);
    eqRef?.current?.setAllGains(flat);
    eqRef?.current?.setBypass(false);
  }

  function onBypassToggle() {
    const next = !bypass;
    setBypass(next);
    eqRef?.current?.setBypass(next);
  }

  return (
    <div className={`eq-panel${!enabled ? " disabled" : ""}${bypass ? " bypassed" : ""}`}>
      <div className="eq-panel-head">
        <span className="eq-panel-title">اکولایزر</span>
        <div className="eq-panel-actions">
          <button
            type="button"
            className={`ghost compact${bypass ? " active" : ""}`}
            onClick={onBypassToggle}
            disabled={!enabled}
            title="عبور بدون فیلتر"
          >
            بای‌پس
          </button>
          <button
            type="button"
            className="ghost compact"
            onClick={onReset}
            disabled={!enabled}
          >
            ریست
          </button>
        </div>
      </div>
      <div className="eq-bands" role="group" aria-label="اکولایزر ۱۰ باند">
        {EQ_BANDS.map((band, i) => (
          <label key={band.hz} className="eq-band">
            <input
              type="range"
              min={EQ_MIN_DB}
              max={EQ_MAX_DB}
              step="0.5"
              value={gains[i]}
              disabled={!enabled || bypass}
              onChange={(e) => onBandChange(i, e.target.value)}
              aria-label={`${band.label} Hz`}
            />
            <span className="eq-band-label">{band.label}</span>
            <span className="eq-band-value mono">
              {gains[i] > 0 ? `+${gains[i]}` : gains[i]}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
