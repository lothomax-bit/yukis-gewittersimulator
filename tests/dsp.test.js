import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RainGen } from '../js/dsp/rain.js';
import { WindGen } from '../js/dsp/wind.js';
import { DropsGen, SURFACES } from '../js/dsp/drops.js';
import { renderThunder } from '../js/dsp/thunder.js';
import { SURFACES as UI_SURFACES } from '../js/state.js';

const SR = 48000;

function run(gen, seconds) {
  const N = Math.round(seconds * SR);
  const L = new Float32Array(N), R = new Float32Array(N);
  for (let i = 0; i < N; i += 128) {
    const n = Math.min(128, N - i);
    gen.process(L.subarray(i, i + n), R.subarray(i, i + n), n);
  }
  return { L, R };
}

function measure(L, R) {
  let peak = 0, sum = 0, finite = true;
  for (let i = 0; i < L.length; i++) {
    if (!Number.isFinite(L[i]) || !Number.isFinite(R[i])) finite = false;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    sum += L[i] * L[i] + R[i] * R[i];
  }
  return { peak, rmsDb: 10 * Math.log10(sum / (2 * L.length) + 1e-20), finite };
}

test('rain: finite, never clips, gets louder with intensity', () => {
  const levels = [0.1, 0.5, 0.95].map((i) => {
    const g = new RainGen(SR, 1);
    g.setIntensity(i);
    const m = measure(...Object.values(run(g, 3)));
    assert.ok(m.finite);
    assert.ok(m.peak <= 1, `peak ${m.peak}`);
    return m.rmsDb;
  });
  assert.ok(levels[0] > -45, `quiet rain still audible (${levels[0].toFixed(1)} dB)`);
  assert.ok(levels[1] > levels[0] && levels[2] > levels[1], levels.join(', '));
});

test('rain: deterministic per seed and stereo-decorrelated overall', () => {
  const a = run(new RainGen(SR, 17), 1);
  const b = run(new RainGen(SR, 17), 1);
  assert.equal(a.L[12345], b.L[12345]);
  assert.equal(a.R[23456], b.R[23456]);
  // Overall stereo correlation should be moderate (neither mono nor out-of-phase)
  let dot = 0, eL = 0, eR = 0;
  for (let i = 0; i < a.L.length; i++) {
    dot += a.L[i] * a.R[i];
    eL += a.L[i] * a.L[i];
    eR += a.R[i] * a.R[i];
  }
  const corr = dot / (Math.sqrt(eL * eR) + 1e-12);
  assert.ok(corr > 0.05 && corr < 0.85, `stereo correlation ${corr.toFixed(3)} out of natural range`);
});

test('wind: finite and audible', () => {
  const g = new WindGen(SR, 2);
  const m = measure(...Object.values(run(g, 3)));
  assert.ok(m.finite);
  assert.ok(m.peak <= 1);
  assert.ok(m.rmsDb > -40);
});

test('drops: every surface works, is audible and level-matched within 8 dB', () => {
  assert.deepEqual(UI_SURFACES.map((s) => s.id), SURFACES, 'UI and DSP surface ids match');
  const levels = SURFACES.map((s) => {
    const g = new DropsGen(SR, 3);
    g.setSurface(s);
    g.setIntensity(0.6);
    const m = measure(...Object.values(run(g, 6)));
    assert.ok(m.finite, s);
    assert.ok(m.peak <= 1, `${s} peak ${m.peak}`);
    assert.ok(m.rmsDb > -35, `${s} too quiet: ${m.rmsDb.toFixed(1)} dB`);
    return m.rmsDb;
  });
  assert.ok(Math.max(...levels) - Math.min(...levels) < 8, levels.map((x) => x.toFixed(1)).join(', '));
});

test('thunder: deterministic per seed, bounded, far is quieter than near', () => {
  const a = renderThunder(SR, { closeness: 0.8, seed: 42 });
  const b = renderThunder(SR, { closeness: 0.8, seed: 42 });
  assert.equal(a.left.length, b.left.length);
  assert.equal(a.left[12345], b.left[12345]);

  const near = measure(a.left, a.right);
  const f = renderThunder(SR, { closeness: 0.1, seed: 7 });
  const far = measure(f.left, f.right);
  assert.ok(near.finite && far.finite);
  assert.ok(near.peak < 1 && far.peak < 1);
  assert.ok(near.rmsDb > far.rmsDb, `near ${near.rmsDb.toFixed(1)} vs far ${far.rmsDb.toFixed(1)}`);
  assert.ok(a.duration > 3 && a.duration < 30, `duration ${a.duration}`);
});
