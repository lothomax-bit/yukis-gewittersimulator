#!/usr/bin/env node
/**
 * Renders WAV previews of every sound layer with the exact same DSP code the
 * app uses, and prints level statistics + render speed.
 *
 *   node scripts/render-previews.mjs [outDir]     (default: previews/)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RainGen } from '../js/dsp/rain.js';
import { DropsGen, SURFACES } from '../js/dsp/drops.js';
import { WindGen } from '../js/dsp/wind.js';
import { renderThunder } from '../js/dsp/thunder.js';

const SR = 48000;
const outDir = process.argv[2] || 'previews';
mkdirSync(outDir, { recursive: true });

function runGen(gen, seconds) {
  const N = Math.round(seconds * SR);
  const L = new Float32Array(N), R = new Float32Array(N);
  const block = 128;
  const t0 = performance.now();
  for (let i = 0; i < N; i += block) {
    const n = Math.min(block, N - i);
    gen.process(L.subarray(i, i + n), R.subarray(i, i + n), n);
  }
  const ms = performance.now() - t0;
  return { L, R, cpu: ms / (seconds * 1000) };
}

function stats(L, R) {
  let peak = 0, sum = 0;
  for (let i = 0; i < L.length; i++) {
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    sum += L[i] * L[i] + R[i] * R[i];
  }
  const rms = Math.sqrt(sum / (2 * L.length));
  const db = (x) => (20 * Math.log10(x + 1e-12)).toFixed(1);
  return `peak ${db(peak)} dBFS, rms ${db(rms)} dBFS`;
}

function writeWav(path, L, R) {
  const n = L.length;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    const s = (x) => Math.round(Math.max(-1, Math.min(1, x)) * 32767);
    buf.writeInt16LE(s(L[i]), 44 + i * 4);
    buf.writeInt16LE(s(R[i]), 46 + i * 4);
  }
  writeFileSync(path, buf);
}

function save(name, L, R, extra = '') {
  writeWav(join(outDir, `${name}.wav`), L, R);
  console.log(`${name.padEnd(22)} ${stats(L, R)} ${extra}`);
}

// Rain
for (const i of [0.2, 0.5, 0.9]) {
  const g = new RainGen(SR, 7);
  g.setIntensity(i);
  const { L, R, cpu } = runGen(g, 12);
  save(`rain-${Math.round(i * 100)}`, L, R, `cpu ${(cpu * 100).toFixed(1)}%`);
}

// Drops per surface
for (const s of SURFACES) {
  const g = new DropsGen(SR, 11);
  g.setSurface(s);
  g.setIntensity(0.5);
  const { L, R, cpu } = runGen(g, 12);
  save(`drops-${s}`, L, R, `cpu ${(cpu * 100).toFixed(1)}%`);
}

// Wind
for (const i of [0.3, 0.8]) {
  const g = new WindGen(SR, 5);
  g.setIntensity(i);
  const { L, R, cpu } = runGen(g, 15);
  save(`wind-${Math.round(i * 100)}`, L, R, `cpu ${(cpu * 100).toFixed(1)}%`);
}

// Thunder
for (const [name, c, seed] of [['near', 0.95, 3], ['mid', 0.55, 8], ['far', 0.15, 21]]) {
  const t0 = performance.now();
  const t = renderThunder(SR, { closeness: c, intensity: 0.6, seed });
  const ms = performance.now() - t0;
  save(`thunder-${name}`, t.left, t.right, `${t.duration.toFixed(1)} s, ${t.segments} segs, render ${ms.toFixed(0)} ms`);
}

// Mix: "Sommergewitter" – 40 s of everything together
{
  const secs = 40;
  const N = secs * SR;
  const L = new Float32Array(N), R = new Float32Array(N);
  const layers = [
    [new RainGen(SR, 1), 0.6, 0.65],
    [new WindGen(SR, 2), 0.3, 0.35],
    [(() => { const d = new DropsGen(SR, 3); d.setSurface('glass'); return d; })(), 0.5, 0.5],
  ];
  const tmpL = new Float32Array(N), tmpR = new Float32Array(N);
  for (const [g, inten, vol] of layers) {
    g.setIntensity(inten);
    tmpL.fill(0); tmpR.fill(0);
    for (let i = 0; i < N; i += 128) g.process(tmpL.subarray(i, i + 128), tmpR.subarray(i, i + 128), 128);
    const v = vol * vol;
    for (let i = 0; i < N; i++) { L[i] += tmpL[i] * v; R[i] += tmpR[i] * v; }
  }
  for (const [at, c, seed] of [[3, 0.35, 4], [17, 0.8, 9], [31, 0.2, 13]]) {
    const t = renderThunder(SR, { closeness: c, intensity: 0.45, seed });
    const off = at * SR, v = 0.7 * 0.7;
    for (let i = 0; i < t.left.length && off + i < N; i++) { L[off + i] += t.left[i] * v; R[off + i] += t.right[i] * v; }
  }
  const m = 0.7 * 0.7;
  for (let i = 0; i < N; i++) { L[i] = Math.tanh(L[i] * m * 1.3); R[i] = Math.tanh(R[i] * m * 1.3); }
  save('mix-sommergewitter', L, R);
}
