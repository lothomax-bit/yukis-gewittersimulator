/**
 * Track catalog for Yukis Gewittersimulator (Alexa Skill).
 *
 * Shared between the offline DSP renderer (scripts/render-alexa-audio.mjs)
 * and the Alexa Lambda backend (alexa/lambda/*).
 *
 * The 4 main presets mirror js/state.js exactly; the remaining 10 profiles
 * cover single-layer / surface / no-thunder combinations so voice commands
 * like "ohne Donner", "mehr Wind", or "Tropfen auf Blechdach" map cleanly
 * to pre-rendered DSP loops.
 */

export const DEFAULT_TRACK_DURATION_SEC = 300; // 5 minutes per loop
export const DEFAULT_FADE_DURATION_SEC = 60;   // 60 seconds gentle sleep-timer fade-out

export const LAYER_NAMES_DE = {
  thunder: 'Donner',
  rain: 'Regen',
  wind: 'Wind',
  drops: 'Tropfen',
};

export const SURFACE_NAMES_DE = {
  glass: 'Fenster',
  metal: 'Blechdach',
  puddle: 'Pfütze und Regenrinne',
  tarp: 'Zeltplane',
};

/** @type {Array<{id: string, name: string, preset?: boolean, seed: number, master: number, layers: Record<string, any>}>} */
export const TRACK_CATALOG = [
  // --- 4 Original Presets (identical to js/state.js) ---
  {
    id: 'sommergewitter',
    name: 'Sommergewitter',
    preset: true,
    seed: 101,
    master: 0.7,
    layers: {
      thunder: { enabled: true, intensity: 0.45, volume: 0.7 },
      rain: { enabled: true, intensity: 0.6, volume: 0.65 },
      wind: { enabled: true, intensity: 0.3, volume: 0.35 },
      drops: { enabled: true, intensity: 0.5, volume: 0.4, surface: 'glass' },
    },
  },
  {
    id: 'landregen',
    name: 'Sanfter Landregen',
    preset: true,
    seed: 102,
    master: 0.6,
    layers: {
      thunder: { enabled: false, intensity: 0.2, volume: 0.5 },
      rain: { enabled: true, intensity: 0.35, volume: 0.7 },
      wind: { enabled: true, intensity: 0.15, volume: 0.3 },
      drops: { enabled: true, intensity: 0.3, volume: 0.45, surface: 'puddle' },
    },
  },
  {
    id: 'fernes-grollen',
    name: 'Fernes Grollen',
    preset: true,
    seed: 103,
    master: 0.65,
    layers: {
      thunder: { enabled: true, intensity: 0.15, volume: 0.6 },
      rain: { enabled: true, intensity: 0.25, volume: 0.5 },
      wind: { enabled: false, intensity: 0.2, volume: 0.3 },
      drops: { enabled: false, intensity: 0.2, volume: 0.3, surface: 'glass' },
    },
  },
  {
    id: 'sturmnacht',
    name: 'Sturmnacht',
    preset: true,
    seed: 104,
    master: 0.7,
    layers: {
      thunder: { enabled: true, intensity: 0.85, volume: 0.75 },
      rain: { enabled: true, intensity: 0.9, volume: 0.7 },
      wind: { enabled: true, intensity: 0.8, volume: 0.55 },
      drops: { enabled: true, intensity: 0.8, volume: 0.4, surface: 'metal' },
    },
  },

  // --- 4 Surface variants without thunder ---
  {
    id: 'regen-glas',
    name: 'Regen ans Fenster',
    seed: 201,
    master: 0.68,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.55, volume: 0.65 },
      wind: { enabled: true, intensity: 0.25, volume: 0.3 },
      drops: { enabled: true, intensity: 0.55, volume: 0.5, surface: 'glass' },
    },
  },
  {
    id: 'regen-blech',
    name: 'Regen auf das Blechdach',
    seed: 202,
    master: 0.68,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.6, volume: 0.6 },
      wind: { enabled: true, intensity: 0.25, volume: 0.3 },
      drops: { enabled: true, intensity: 0.6, volume: 0.5, surface: 'metal' },
    },
  },
  {
    id: 'regen-pfuetze',
    name: 'Regen in Pfütze und Rinne',
    seed: 203,
    master: 0.65,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.5, volume: 0.65 },
      wind: { enabled: false, intensity: 0.15, volume: 0.25 },
      drops: { enabled: true, intensity: 0.55, volume: 0.55, surface: 'puddle' },
    },
  },
  {
    id: 'regen-zelt',
    name: 'Regen auf die Zeltplane',
    seed: 204,
    master: 0.68,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.55, volume: 0.6 },
      wind: { enabled: true, intensity: 0.3, volume: 0.35 },
      drops: { enabled: true, intensity: 0.6, volume: 0.55, surface: 'tarp' },
    },
  },

  // --- 3 Surface variants with thunder (glass+thunder is covered by sommergewitter) ---
  {
    id: 'gewitter-blech',
    name: 'Gewitter auf dem Blechdach',
    seed: 301,
    master: 0.7,
    layers: {
      thunder: { enabled: true, intensity: 0.5, volume: 0.7 },
      rain: { enabled: true, intensity: 0.6, volume: 0.65 },
      wind: { enabled: true, intensity: 0.35, volume: 0.35 },
      drops: { enabled: true, intensity: 0.6, volume: 0.45, surface: 'metal' },
    },
  },
  {
    id: 'gewitter-pfuetze',
    name: 'Gewitter mit Pfütze und Rinne',
    seed: 302,
    master: 0.7,
    layers: {
      thunder: { enabled: true, intensity: 0.45, volume: 0.7 },
      rain: { enabled: true, intensity: 0.55, volume: 0.65 },
      wind: { enabled: true, intensity: 0.25, volume: 0.3 },
      drops: { enabled: true, intensity: 0.55, volume: 0.5, surface: 'puddle' },
    },
  },
  {
    id: 'gewitter-zelt',
    name: 'Gewitter auf der Zeltplane',
    seed: 303,
    master: 0.7,
    layers: {
      thunder: { enabled: true, intensity: 0.5, volume: 0.7 },
      rain: { enabled: true, intensity: 0.6, volume: 0.6 },
      wind: { enabled: true, intensity: 0.4, volume: 0.4 },
      drops: { enabled: true, intensity: 0.6, volume: 0.5, surface: 'tarp' },
    },
  },

  // --- 3 Minimal / Focused profiles ---
  {
    id: 'regen-pur',
    name: 'Reiner Regen',
    seed: 401,
    master: 0.68,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.55, volume: 0.75 },
      wind: { enabled: false, intensity: 0.0, volume: 0.3 },
      drops: { enabled: false, intensity: 0.0, volume: 0.3, surface: 'glass' },
    },
  },
  {
    id: 'regen-wind',
    name: 'Regen und Sturmwind',
    seed: 402,
    master: 0.7,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: true, intensity: 0.7, volume: 0.65 },
      wind: { enabled: true, intensity: 0.8, volume: 0.65 },
      drops: { enabled: false, intensity: 0.0, volume: 0.3, surface: 'glass' },
    },
  },
  {
    id: 'wind-pur',
    name: 'Reiner Wind',
    seed: 403,
    master: 0.7,
    layers: {
      thunder: { enabled: false, intensity: 0.0, volume: 0.5 },
      rain: { enabled: false, intensity: 0.0, volume: 0.5 },
      wind: { enabled: true, intensity: 0.6, volume: 0.75 },
      drops: { enabled: false, intensity: 0.0, volume: 0.3, surface: 'glass' },
    },
  },
];

export function getTrackById(id) {
  return TRACK_CATALOG.find((t) => t.id === id) || null;
}
