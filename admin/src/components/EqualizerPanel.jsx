import { useCallback, useEffect, useState } from "react";
import {
  EQ_BANDS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  defaultEqGains,
  loadEqGains,
  saveEqGains,
} from "../eqGraph.js";

const DB_SPAN = EQ_MAX_DB - EQ_MIN_DB;

function formatDb(db) {
  if (db === 0) return "0";
  const sign = db > 0 ? "+" : "";
  return `${sign}${Number(db).toFixed(db % 1 === 0 ? 0 : 1)}`;
}

/** Fraction from bottom of the fader track (0 = −12 dB, 1 = +12 dB). */
function gainToUnit(db) {
  return (Number(db) - EQ_MIN_DB) / DB_SPAN;
}

/** Multi-band EQ controls; applies to the live graph via `eqRef`. */
export default function EqualizerPanel({
  eqRef,
  enabled = false,
  graphKey = 0,
  network = null,
  visualizer = null,
}) {
  const [gains, setGains] = useState(() => loadEqGains());
  const [bypass, setBypass] = useState(false);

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
    <div
      className={`eq-panel eq-combo${!enabled ? " is-disabled" : ""}${bypass ? " is-bypassed" : ""}`}
    >
      {network ? <div className="eq-combo-network">{network}</div> : null}
      {visualizer ? <div className="eq-combo-viz">{visualizer}</div> : null}

      <div className="eq-panel-head">
        <div className="eq-panel-brand">
          <span className={`eq-led${enabled && !bypass ? " on" : ""}`} aria-hidden />
          <span className="eq-panel-title">EQ</span>
        </div>
        <div className="eq-panel-actions">
          <button
            type="button"
            className={`eq-btn${bypass ? " is-on" : ""}`}
            onClick={onBypassToggle}
            disabled={!enabled}
            title="عبور بدون فیلتر"
          >
            BYPASS
          </button>
          <button
            type="button"
            className="eq-btn"
            onClick={onReset}
            disabled={!enabled}
          >
            FLAT
          </button>
        </div>
      </div>

      <div className="eq-deck">
        <div className="eq-scale" aria-hidden>
          <span>+12</span>
          <span>+6</span>
          <span className="eq-scale-zero">0</span>
          <span>−6</span>
          <span>−12</span>
        </div>

        <div className="eq-bands" role="group" aria-label="اکولایزر ۱۰ باند">
          {EQ_BANDS.map((band, i) => {
            const db = gains[i];
            const unit = gainToUnit(db);
            const center = 0.5;
            const fillTop = db >= 0 ? 1 - unit : center;
            const fillHeight = Math.abs(unit - center);

            return (
              <div key={band.hz} className="eq-band">
                <span className="eq-band-db mono">{formatDb(db)}</span>
                <div className="eq-fader">
                  <div className="eq-fader-slot">
                    <span className="eq-tick" style={{ top: "0%" }} />
                    <span className="eq-tick" style={{ top: "25%" }} />
                    <span className="eq-tick eq-tick-zero" style={{ top: "50%" }} />
                    <span className="eq-tick" style={{ top: "75%" }} />
                    <span className="eq-tick" style={{ top: "100%" }} />
                    <div
                      className={`eq-fader-fill${db >= 0 ? " boost" : " cut"}`}
                      style={{
                        top: `${fillTop * 100}%`,
                        height: `${fillHeight * 100}%`,
                      }}
                    />
                  </div>
                  <input
                    type="range"
                    className="eq-fader-input"
                    min={EQ_MIN_DB}
                    max={EQ_MAX_DB}
                    step="0.5"
                    value={db}
                    disabled={!enabled || bypass}
                    onChange={(e) => onBandChange(i, e.target.value)}
                    aria-label={`${band.label} Hz`}
                  />
                  <div
                    className="eq-fader-cap"
                    style={{ top: `${(1 - unit) * 100}%` }}
                    aria-hidden
                  />
                </div>
                <span className="eq-band-freq">{band.label}</span>
              </div>
            );
          })}
        </div>

        <div className="eq-scale eq-scale-end" aria-hidden>
          <span>+12</span>
          <span>+6</span>
          <span className="eq-scale-zero">0</span>
          <span>−6</span>
          <span>−12</span>
        </div>
      </div>

      <div className="eq-footer">
        <span>Hz</span>
        <span>peaking · Q 1.4</span>
      </div>
    </div>
  );
}
