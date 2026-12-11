#!/usr/bin/env node
/**
 * Renders seamless looping MP3 (or WAV) tracks and 60-second fade-out tracks
 * for the Alexa Skill using the exact same DSP modules as the web app.
 *
 * Usage:
 *   node scripts/render-alexa-audio.mjs [options]
 *
 * Options:
 *   --out <dir>        Output directory (default: alexa/audio)
 *   --duration <sec>   Loop duration in seconds (default: 300)
 *   --fade <sec>       Fade-out track duration in seconds (default: 60)
 *   --only <id1,id2>   Comma-separated list of track IDs to render
 *   --format <mp3|wav> Output format (default: mp3, requires ffmpeg)
 *   --bitrate <kbps>   MP3 bitrate in kbps (default: 128)
 *   --dry-run          Print planned tracks without rendering
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { RainGen } from '../js/dsp/rain.js';
import { DropsGen } from '../js/dsp/drops.js';
import { WindGen } from '../js/dsp/wind.js';
import { renderThunder } from '../js/dsp/thunder.js';
import { mulberry32 } from '../js/dsp/util.js';
import {
  TRACK_CATALOG,
  DEFAULT_TRACK_DURATION_SEC,
  DEFAULT_FADE_DURATION_SEC,
} from '../alexa/lambda/catalog.js';

const SR = 48000;
const BLOCK = 128;
const MAKEUP_GAIN = 2.5;
const CROSSFADE_SEC = 4;

function parseArgs(argv) {
  const opts = {
    out: 'alexa/audio',
    duration: DEFAULT_TRACK_DURATION_SEC,
    fade: DEFAULT_FADE_DURATION_SEC,
    only: null,
    format: 'mp3',
    bitrate: 128,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') opts.out = argv[++i];
    else if (a === '--duration') opts.duration = Math.max(5, Number(argv[++i]) || DEFAULT_TRACK_DURATION_SEC);
    else if (a === '--fade') opts.fade = Math.max(3, Number(argv[++i]) || DEFAULT_FADE_DURATION_SEC);
    else if (a === '--only') opts.only = new Set(String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--format') opts.format = argv[++i] === 'wav' ? 'wav' : 'mp3';
    else if (a === '--bitrate') opts.bitrate = Math.max(64, Number(argv[++i]) || 128);
    else if (a === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Renders a stereo mix for the given track profile.
 * If `seamlessLoop` is true, renders an extra crossfade tail and folds it onto
 * the start with an equal-power fade so looping produces zero click or dip.
 */
function renderMix(track, seconds, { seamlessLoop = false, fadeOut = false, seedOffset = 0 } = {}) {
  const xfadeSamples = seamlessLoop ? Math.min(Math.floor(seconds * 0.25 * SR), CROSSFADE_SEC * SR) : 0;
  const targetSamples = Math.round(seconds * SR);
  const totalSamples = targetSamples + xfadeSamples;

  const L = new Float32Array(totalSamples);
  const R = new Float32Array(totalSamples);
  const tmpL = new Float32Array(BLOCK);
  const tmpR = new Float32Array(BLOCK);

  const baseSeed = track.seed * 997 + seedOffset;

  // Continuous layers (rain, wind, drops)
  const activeGens = [];
  if (track.layers.rain?.enabled) {
    const g = new RainGen(SR, baseSeed + 1);
    g.setIntensity(track.layers.rain.intensity);
    activeGens.push([g, track.layers.rain.volume ** 1.5]);
  }
  if (track.layers.wind?.enabled) {
    const g = new WindGen(SR, baseSeed + 2);
    g.setIntensity(track.layers.wind.intensity);
    activeGens.push([g, track.layers.wind.volume ** 1.5]);
  }
  if (track.layers.drops?.enabled) {
    const g = new DropsGen(SR, baseSeed + 3);
    g.setSurface(track.layers.drops.surface || 'glass');
    g.setIntensity(track.layers.drops.intensity);
    activeGens.push([g, track.layers.drops.volume ** 1.5]);
  }

  // Warm up generators by 1 second so reverb/envelopes start in steady state
  for (const [g] of activeGens) {
    for (let i = 0; i < SR; i += BLOCK) {
      tmpL.fill(0); tmpR.fill(0);
      g.process(tmpL, tmpR, BLOCK);
    }
  }

  for (const [g, gain] of activeGens) {
    for (let i = 0; i < totalSamples; i += BLOCK) {
      const n = Math.min(BLOCK, totalSamples - i);
      tmpL.fill(0); tmpR.fill(0);
      g.process(tmpL, tmpR, n);
      for (let j = 0; j < n; j++) {
        L[i + j] += tmpL[j] * gain;
        R[i + j] += tmpR[j] * gain;
      }
    }
  }

  // Thunder strikes (same intensity/closeness distribution as js/audio/layers/thunder.js)
  if (track.layers.thunder?.enabled) {
    const rng = mulberry32(baseSeed + 77);
    const inten = track.layers.thunder.intensity;
    const gain = track.layers.thunder.volume ** 1.5;
    const meanGap = lerp(70, 12, inten);
    // Avoid placing a loud thunder onset right on the loop boundary or at the very end of a fade-out
    const maxStartSec = Math.max(2, seconds - (fadeOut ? 12 : CROSSFADE_SEC + 8));
    let tSec = Math.min(maxStartSec, 2 + rng() * Math.min(6, meanGap * 0.4));
    let strikeIdx = 0;

    while (tSec < maxStartSec) {
      const closeness = Math.min(1, rng() ** lerp(2.2, 0.8, inten) * lerp(0.6, 1, inten));
      const strike = renderThunder(SR, {
        closeness,
        intensity: inten,
        seed: baseSeed + 1000 + strikeIdx * 31,
      });
      const offset = Math.round(tSec * SR);
      for (let i = 0; i < strike.left.length && offset + i < totalSamples; i++) {
        L[offset + i] += strike.left[i] * gain;
        R[offset + i] += strike.right[i] * gain;
      }
      strikeIdx++;
      tSec += meanGap * (0.45 + rng() * 1.1);
    }
  }

  // Master gain + soft limiter (matches engine.js perceptual curve & headroom)
  const masterGain = (track.master ** 1.5) * MAKEUP_GAIN * 0.55;
  for (let i = 0; i < totalSamples; i++) {
    L[i] = Math.tanh(L[i] * masterGain);
    R[i] = Math.tanh(R[i] * masterGain);
  }

  // Equal-power crossfade tail onto head for seamless looping
  const outL = L.subarray(0, targetSamples);
  const outR = R.subarray(0, targetSamples);
  if (xfadeSamples > 0) {
    for (let i = 0; i < xfadeSamples; i++) {
      const p = i / xfadeSamples;
      const fadeIn = Math.sin(p * Math.PI * 0.5);
      const fadeOutW = Math.cos(p * Math.PI * 0.5);
      outL[i] = outL[i] * fadeIn + L[targetSamples + i] * fadeOutW;
      outR[i] = outR[i] * fadeIn + R[targetSamples + i] * fadeOutW;
    }
  }

  // Exponential-feeling sleep-timer fade-out (matches engine.js fadeOut curve)
  if (fadeOut) {
    const tau = targetSamples / 4;
    const endVal = Math.exp(-targetSamples / tau);
    for (let i = 0; i < targetSamples; i++) {
      const env = (Math.exp(-i / tau) - endVal) / (1 - endVal);
      outL[i] *= env;
      outR[i] *= env;
    }
  }

  return { L: outL, R: outR };
}

function pcm16Buffer(L, R) {
  const n = L.length;
  const buf = Buffer.allocUnsafe(n * 4);
  for (let i = 0; i < n; i++) {
    const l = Math.round(Math.max(-1, Math.min(1, L[i])) * 32767);
    const r = Math.round(Math.max(-1, Math.min(1, R[i])) * 32767);
    buf.writeInt16LE(l, i * 4);
    buf.writeInt16LE(r, i * 4 + 2);
  }
  return buf;
}

function writeWav(path, L, R) {
  const pcm = pcm16Buffer(L, R);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SR, 24); header.writeUInt32LE(SR * 4, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  writeFileSync(path, Buffer.concat([header, pcm]));
}

function writeMp3(path, L, R, bitrate) {
  const pcm = pcm16Buffer(L, R);
  const res = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel', 'error',
      '-f', 's16le',
      '-ar', String(SR),
      '-ac', '2',
      '-i', 'pipe:0',
      '-codec:a', 'libmp3lame',
      '-b:a', `${bitrate}k`,
      '-write_xing', '0',
      path,
    ],
    { input: pcm, maxBuffer: 10 * 1024 * 1024 },
  );
  if (res.error) {
    throw new Error(`ffmpeg konnte nicht gestartet werden (${res.error.message}). Bitte ffmpeg installieren oder --format wav nutzen.`);
  }
  if (res.status !== 0) {
    throw new Error(`ffmpeg Fehler (Exit ${res.status}): ${res.stderr?.toString()}`);
  }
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

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tracks = opts.only
    ? TRACK_CATALOG.filter((t) => opts.only.has(t.id))
    : TRACK_CATALOG;

  if (tracks.length === 0) {
    console.error('Keine passenden Track-IDs gefunden.');
    process.exit(1);
  }

  console.log(`Rendering ${tracks.length} Track(s) → ${opts.out}/ (${opts.duration}s Loop + ${opts.fade}s Fade-Out, ${opts.format.toUpperCase()})`);
  if (opts.dryRun) {
    for (const t of tracks) console.log(`  - ${t.id} (${t.name})`);
    return;
  }

  mkdirSync(opts.out, { recursive: true });
  const ext = opts.format;

  for (const track of tracks) {
    const t0 = performance.now();
    const loop = renderMix(track, opts.duration, { seamlessLoop: true, seedOffset: 0 });
    const loopPath = join(opts.out, `${track.id}.${ext}`);
    if (ext === 'mp3') writeMp3(loopPath, loop.L, loop.R, opts.bitrate);
    else writeWav(loopPath, loop.L, loop.R);

    const fade = renderMix(track, opts.fade, { fadeOut: true, seedOffset: 500 });
    const fadePath = join(opts.out, `${track.id}-fadeout.${ext}`);
    if (ext === 'mp3') writeMp3(fadePath, fade.L, fade.R, opts.bitrate);
    else writeWav(fadePath, fade.L, fade.R);

    const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
    console.log(`  ✓ ${track.id.padEnd(18)} ${stats(loop.L, loop.R)}  (${elapsed}s)`);
  }
  console.log('Fertig!');
}

main();
