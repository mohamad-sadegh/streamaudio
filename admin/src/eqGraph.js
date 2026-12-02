/** Classic 10-band graphic EQ center frequencies (Hz). */
export const EQ_BANDS = [
  { hz: 31, label: "31" },
  { hz: 62, label: "62" },
  { hz: 125, label: "125" },
  { hz: 250, label: "250" },
  { hz: 500, label: "500" },
  { hz: 1000, label: "1k" },
  { hz: 2000, label: "2k" },
  { hz: 4000, label: "4k" },
  { hz: 8000, label: "8k" },
  { hz: 16000, label: "16k" },
];

export const EQ_MIN_DB = -12;
export const EQ_MAX_DB = 12;
export const EQ_STORAGE_KEY = "eq-bands";
const EQ_Q = 1.4;

export function defaultEqGains() {
  return EQ_BANDS.map(() => 0);
}

export function loadEqGains() {
  try {
    const raw = sessionStorage.getItem(EQ_STORAGE_KEY);
    if (!raw) return defaultEqGains();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length !== EQ_BANDS.length) {
      return defaultEqGains();
    }
    return parsed.map((v) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return 0;
      return Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, n));
    });
  } catch {
    return defaultEqGains();
  }
}

export function saveEqGains(gains) {
  try {
    sessionStorage.setItem(EQ_STORAGE_KEY, JSON.stringify(gains));
  } catch {
    /* ignore quota / private mode */
  }
}

/**
 * Build a peaking-filter chain between `input` and `output`.
 * Returns controllers; call dispose() before tearing down the parent graph.
 */
export function createEqGraph(audioCtx, input, output, initialGains = defaultEqGains()) {
  const filters = EQ_BANDS.map((band, i) => {
    const filter = audioCtx.createBiquadFilter();
    filter.type = "peaking";
    filter.frequency.value = band.hz;
    filter.Q.value = EQ_Q;
    filter.gain.value = initialGains[i] ?? 0;
    return filter;
  });

  let bypass = false;

  function disconnectChain() {
    try {
      input.disconnect();
    } catch {
      /* ignore */
    }
    for (const f of filters) {
      try {
        f.disconnect();
      } catch {
        /* ignore */
      }
    }
  }

  function connectFiltered() {
    disconnectChain();
    let prev = input;
    for (const f of filters) {
      prev.connect(f);
      prev = f;
    }
    prev.connect(output);
  }

  function connectBypass() {
    disconnectChain();
    input.connect(output);
  }

  connectFiltered();

  return {
    filters,
    setBandGain(index, db) {
      const filter = filters[index];
      if (!filter) return;
      const n = Number(db);
      if (!Number.isFinite(n)) return;
      filter.gain.value = Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, n));
    },
    setAllGains(gains) {
      for (let i = 0; i < filters.length; i++) {
        const n = Number(gains[i]);
        filters[i].gain.value = Number.isFinite(n)
          ? Math.min(EQ_MAX_DB, Math.max(EQ_MIN_DB, n))
          : 0;
      }
    },
    setBypass(enabled) {
      bypass = Boolean(enabled);
      if (bypass) connectBypass();
      else connectFiltered();
    },
    getBypass() {
      return bypass;
    },
    dispose() {
      try {
        input.disconnect();
      } catch {
        /* ignore */
      }
      for (const f of filters) {
        try {
          f.disconnect();
        } catch {
          /* ignore */
        }
      }
    },
  };
}
