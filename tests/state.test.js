import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultState, sanitize, loadState, saveState, applyPreset, STORAGE_KEY, LAYERS, PRESETS } from '../js/state.js';

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    data,
  };
}

test('defaults contain every layer', () => {
  const s = defaultState();
  for (const { id } of LAYERS) {
    assert.ok(s.layers[id], id);
    assert.equal(typeof s.layers[id].enabled, 'boolean');
  }
});

test('sanitize clamps and fills gaps', () => {
  const s = sanitize({ master: 5, layers: { rain: { intensity: -1, volume: 'x', enabled: true } }, timerMinutes: 999 });
  assert.equal(s.master, 1);
  assert.equal(s.layers.rain.intensity, 0);
  assert.equal(s.layers.rain.volume, defaultState().layers.rain.volume);
  assert.equal(s.layers.rain.enabled, true);
  assert.ok(s.layers.thunder);
  assert.equal(s.timerMinutes, 180);
});

test('loadState survives corrupt JSON and missing storage', () => {
  assert.deepEqual(loadState(memoryStorage({ [STORAGE_KEY]: '{not json' })), defaultState());
  assert.deepEqual(loadState(null), defaultState());
});

test('save → load round trip', () => {
  const st = memoryStorage();
  const s = defaultState();
  s.master = 0.42;
  s.layers.wind.enabled = true;
  s.layers.wind.intensity = 0.9;
  saveState(s, st);
  const back = loadState(st);
  assert.equal(back.master, 0.42);
  assert.equal(back.layers.wind.intensity, 0.9);
});

test('presets are complete and applied immutably', () => {
  for (const p of PRESETS) for (const { id } of LAYERS) assert.ok(p.layers[id], `${p.id}.${id}`);
  const s = defaultState();
  const n = applyPreset(s, 'sturmnacht');
  assert.equal(n.preset, 'sturmnacht');
  n.layers.rain.volume = 0;
  assert.notEqual(PRESETS.find((p) => p.id === 'sturmnacht').layers.rain.volume, 0);
  assert.equal(applyPreset(s, 'nope'), s);
});
