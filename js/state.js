/**
 * App state: defaults, presets, persistence and validation.
 */
export const STORAGE_KEY = 'yukis-gewitter:v1';

export const LAYERS = [
  { id: 'thunder', name: 'Donner', desc: 'Grollen in der Ferne bis nahe Einschläge',
    icon: '<svg viewBox="0 0 24 24"><path d="M7 15a4.5 4.5 0 1 1 1.1-8.86A5.5 5.5 0 0 1 18.5 8 3.5 3.5 0 0 1 18 15"/><path d="m12.5 13-2.5 4h3.5l-2 4"/></svg>' },
  { id: 'rain', name: 'Regen', desc: 'Vom Nieseln bis zum Platzregen',
    icon: '<svg viewBox="0 0 24 24"><path d="M7 13a4.5 4.5 0 1 1 1.1-8.86A5.5 5.5 0 0 1 18.5 6 3.5 3.5 0 0 1 18 13"/><path d="m8 16-1 3M12 16l-1 3M16 16l-1 3"/></svg>' },
  { id: 'wind', name: 'Wind', desc: 'Sanfte Brise bis Sturmböen',
    icon: '<svg viewBox="0 0 24 24"><path d="M3 9h11a3 3 0 1 0-3-3"/><path d="M3 15h15a3 3 0 1 1-3 3"/><path d="M3 12h7"/></svg>' },
  { id: 'drops', name: 'Tropfen', desc: 'Einzelne Tropfen – wähle die Oberfläche',
    icon: '<svg viewBox="0 0 24 24"><path d="M3 11 12 4l9 7"/><path d="M6 14.5c0 1 .7 1.8 1.5 1.8S9 15.5 9 14.5 7.5 11.8 7.5 11.8 6 13.5 6 14.5Z"/><path d="M14 18c0 1 .7 1.8 1.5 1.8S17 19 17 18s-1.5-2.7-1.5-2.7S14 17 14 18Z"/></svg>' },
];

/** Surfaces for the drops layer (ids must match js/dsp/drops.js). */
export const SURFACES = [
  { id: 'glass', name: 'Fenster' },
  { id: 'metal', name: 'Blechdach' },
  { id: 'puddle', name: 'Pfütze & Rinne' },
  { id: 'tarp', name: 'Zeltplane' },
];

export const PRESETS = [
  { id: 'landregen', name: 'Sanfter Landregen', master: 0.6, layers: {
    thunder: { enabled: false, intensity: 0.2, volume: 0.5 },
    rain: { enabled: true, intensity: 0.35, volume: 0.7 },
    wind: { enabled: true, intensity: 0.15, volume: 0.3 },
    drops: { enabled: true, intensity: 0.3, volume: 0.45, surface: 'puddle' },
  } },
  { id: 'sommergewitter', name: 'Sommergewitter', master: 0.7, layers: {
    thunder: { enabled: true, intensity: 0.45, volume: 0.7 },
    rain: { enabled: true, intensity: 0.6, volume: 0.65 },
    wind: { enabled: true, intensity: 0.3, volume: 0.35 },
    drops: { enabled: true, intensity: 0.5, volume: 0.4, surface: 'glass' },
  } },
  { id: 'fernes-grollen', name: 'Fernes Grollen', master: 0.65, layers: {
    thunder: { enabled: true, intensity: 0.15, volume: 0.6 },
    rain: { enabled: true, intensity: 0.25, volume: 0.5 },
    wind: { enabled: false, intensity: 0.2, volume: 0.3 },
    drops: { enabled: false, intensity: 0.2, volume: 0.3, surface: 'glass' },
  } },
  { id: 'sturmnacht', name: 'Sturmnacht', master: 0.7, layers: {
    thunder: { enabled: true, intensity: 0.85, volume: 0.75 },
    rain: { enabled: true, intensity: 0.9, volume: 0.7 },
    wind: { enabled: true, intensity: 0.8, volume: 0.55 },
    drops: { enabled: true, intensity: 0.8, volume: 0.4, surface: 'metal' },
  } },
];

export function defaultState() {
  const p = PRESETS.find((x) => x.id === 'sommergewitter');
  return {
    master: p.master,
    layers: structuredClone(p.layers),
    timerMinutes: 30,
    preset: p.id,
  };
}

const clamp01 = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);

/** Merge untrusted data onto defaults, clamping every value. */
export function sanitize(raw) {
  const def = defaultState();
  if (!raw || typeof raw !== 'object') return def;
  const out = { ...def, layers: {} };
  out.master = clamp01(raw.master, def.master);
  for (const { id } of LAYERS) {
    const d = def.layers[id];
    const r = (raw.layers && raw.layers[id]) || {};
    out.layers[id] = {
      enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
      intensity: clamp01(r.intensity, d.intensity),
      volume: clamp01(r.volume, d.volume),
    };
    if (id === 'drops') {
      out.layers[id].surface = SURFACES.some((x) => x.id === r.surface) ? r.surface : d.surface;
    }
  }
  const tm = Number(raw.timerMinutes);
  out.timerMinutes = Number.isFinite(tm) ? Math.min(180, Math.max(5, Math.round(tm / 5) * 5)) : def.timerMinutes;
  out.preset = PRESETS.some((p) => p.id === raw.preset) ? raw.preset : null;
  return out;
}

export function loadState(storage = globalThis.localStorage) {
  try {
    const txt = storage?.getItem(STORAGE_KEY);
    return txt ? sanitize(JSON.parse(txt)) : defaultState();
  } catch {
    return defaultState();
  }
}

export function saveState(state, storage = globalThis.localStorage) {
  try { storage?.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* quota / private mode */ }
}

/** Returns a new state with the preset applied. */
export function applyPreset(state, presetId) {
  const p = PRESETS.find((x) => x.id === presetId);
  if (!p) return state;
  return { ...state, master: p.master, layers: structuredClone(p.layers), preset: p.id };
}
