/**
 * Maps user voice commands onto the Gewittersimulator state and resolves the
 * closest pre-rendered DSP track from TRACK_CATALOG.
 */
import { TRACK_CATALOG, getTrackById } from './catalog.js';

const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

const LAYER_IDS = ['thunder', 'rain', 'wind', 'drops'];
const SURFACES = ['glass', 'metal', 'puddle', 'tarp'];

export function defaultSkillState() {
  const base = getTrackById('sommergewitter') || TRACK_CATALOG[0];
  return {
    preset: base.id,
    trackId: base.id,
    layers: structuredClone(base.layers),
    timerEndEpochMs: null,
    pausedOffsetMs: 0,
  };
}

export function sanitizeSkillState(raw) {
  const def = defaultSkillState();
  if (!raw || typeof raw !== 'object') return def;
  const layers = {};
  for (const id of LAYER_IDS) {
    const d = def.layers[id];
    const r = raw.layers?.[id] || {};
    layers[id] = {
      enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
      intensity: typeof r.intensity === 'number' && Number.isFinite(r.intensity) ? clamp01(r.intensity) : d.intensity,
      volume: typeof r.volume === 'number' && Number.isFinite(r.volume) ? clamp01(r.volume) : d.volume,
    };
    if (id === 'drops') {
      layers[id].surface = SURFACES.includes(r.surface) ? r.surface : d.surface;
    }
  }
  const track = getTrackById(raw.trackId) ? raw.trackId : resolveBestTrack({ layers }).id;
  return {
    preset: typeof raw.preset === 'string' ? raw.preset : null,
    trackId: track,
    layers,
    timerEndEpochMs: typeof raw.timerEndEpochMs === 'number' && Number.isFinite(raw.timerEndEpochMs)
      ? raw.timerEndEpochMs
      : null,
    pausedOffsetMs: typeof raw.pausedOffsetMs === 'number' && raw.pausedOffsetMs >= 0
      ? Math.floor(raw.pausedOffsetMs)
      : 0,
  };
}

export function applyPresetToState(state, presetId) {
  const track = getTrackById(presetId);
  if (!track) return null;
  return {
    ...state,
    preset: track.preset ? track.id : null,
    trackId: track.id,
    layers: structuredClone(track.layers),
    pausedOffsetMs: 0,
  };
}

export function toggleLayer(state, layerId, enabled) {
  if (!LAYER_IDS.includes(layerId)) return null;
  const layers = structuredClone(state.layers);
  layers[layerId].enabled = Boolean(enabled);
  if (enabled && layers[layerId].intensity < 0.25) {
    layers[layerId].intensity = 0.5;
  }
  // Never end up with all four layers silent
  const anyEnabled = LAYER_IDS.some((id) => layers[id].enabled);
  if (!anyEnabled) {
    layers.rain.enabled = true;
    layers.rain.intensity = Math.max(layers.rain.intensity, 0.4);
  }
  const best = resolveBestTrack({ layers });
  return {
    ...state,
    preset: best.preset ? best.id : null,
    trackId: best.id,
    layers,
    pausedOffsetMs: 0,
  };
}

export function adjustLayer(state, layerId, direction) {
  if (!LAYER_IDS.includes(layerId)) return null;
  const layers = structuredClone(state.layers);
  const delta = direction === 'less' ? -0.35 : 0.35;
  if (direction !== 'less') {
    layers[layerId].enabled = true;
  }
  layers[layerId].intensity = clamp01(layers[layerId].intensity + delta);
  if (direction === 'less' && layers[layerId].intensity <= 0.05) {
    layers[layerId].enabled = false;
  }
  const anyEnabled = LAYER_IDS.some((id) => layers[id].enabled);
  if (!anyEnabled) {
    layers.rain.enabled = true;
    layers.rain.intensity = 0.25;
  }
  const best = resolveBestTrack({ layers });
  return {
    ...state,
    preset: best.preset ? best.id : null,
    trackId: best.id,
    layers,
    pausedOffsetMs: 0,
  };
}

export function setSurface(state, surfaceId) {
  if (!SURFACES.includes(surfaceId)) return null;
  const layers = structuredClone(state.layers);
  layers.drops.enabled = true;
  layers.drops.surface = surfaceId;
  if (layers.drops.intensity < 0.35) layers.drops.intensity = 0.55;
  if (!layers.rain.enabled) {
    layers.rain.enabled = true;
    layers.rain.intensity = Math.max(layers.rain.intensity, 0.5);
  }
  const best = resolveBestTrack({ layers });
  return {
    ...state,
    preset: best.preset ? best.id : null,
    trackId: best.id,
    layers,
    pausedOffsetMs: 0,
  };
}

/**
 * Weighted distance between desired layer state and a candidate catalog track.
 * Lower score = better match.
 */
function distance(desiredLayers, candidateLayers) {
  let score = 0;

  // Thunder on/off is the strongest perceptual distinction
  const tD = desiredLayers.thunder;
  const tC = candidateLayers.thunder;
  if (tD.enabled !== tC.enabled) score += 10;
  else if (tD.enabled) score += Math.abs(tD.intensity - tC.intensity) * 4.5;

  // Rain on/off and intensity
  const rD = desiredLayers.rain;
  const rC = candidateLayers.rain;
  if (rD.enabled !== rC.enabled) score += 7;
  else if (rD.enabled) score += Math.abs(rD.intensity - rC.intensity) * 3.5;

  // Wind on/off and intensity
  const wD = desiredLayers.wind;
  const wC = candidateLayers.wind;
  if (wD.enabled !== wC.enabled) score += 3.5;
  else if (wD.enabled) score += Math.abs(wD.intensity - wC.intensity) * 4.0;

  // Drops on/off and surface match
  const dD = desiredLayers.drops;
  const dC = candidateLayers.drops;
  if (dD.enabled !== dC.enabled) {
    score += 4.5;
  } else if (dD.enabled) {
    if (dD.surface !== dC.surface) score += 2.2;
    score += Math.abs(dD.intensity - dC.intensity) * 1.2;
  }

  return score;
}

/**
 * Finds the catalog track that best matches the user's desired layer state.
 */
export function resolveBestTrack(state, catalog = TRACK_CATALOG) {
  let best = catalog[0];
  let bestScore = Infinity;
  for (const track of catalog) {
    const s = distance(state.layers, track.layers);
    if (s < bestScore) {
      bestScore = s;
      best = track;
    }
  }
  return best;
}

/** Cycles to the next/previous preset for AMAZON.NextIntent / PreviousIntent. */
export function cyclePreset(state, step = 1) {
  const presets = TRACK_CATALOG.filter((t) => t.preset);
  const idx = presets.findIndex((p) => p.id === state.preset || p.id === state.trackId);
  const nextIdx = idx < 0 ? 0 : (idx + step + presets.length) % presets.length;
  return applyPresetToState(state, presets[nextIdx].id);
}
