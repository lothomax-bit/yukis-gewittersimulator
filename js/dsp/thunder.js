import { mulberry32, lerp, clamp, onePoleCoef, Brown } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Physically inspired thunder.
 *
 * A tortuous lightning channel (main stroke, branches, optional horizontal
 * "spider" channel) is built from hundreds of short segments. Every segment
 * emits an N-shaped shock wave. Each wave reaches the listener after r/343 s,
 * attenuated by 1/r, low-passed by air absorption (more for far segments) and
 * strongest when the segment is perpendicular to the line of sight. The sum
 * gives the characteristic crack → crackle → rolling rumble by itself.
 * Terrain echoes, a low rumble bed and a long reverb add the landscape.
 *
 * Returns { left, right, sampleRate } (Float32Arrays).
 */
const C = 343; // speed of sound m/s

export function renderThunder(sr, { closeness = 0.5, intensity = 0.5, seed } = {}) {
  const rng = mulberry32(seed ?? Math.floor(Math.random() * 2 ** 32));
  const rand = (a, b) => lerp(a, b, rng());
  closeness = clamp(closeness, 0, 1);

  // ---------- 1. geometry ----------
  const segs = [];
  const dist = lerp(9000, 300, closeness ** 0.8) * rand(0.85, 1.15);
  const az = rng() * Math.PI * 2;
  const gx = Math.cos(az) * dist;
  const gy = Math.sin(az) * dist;
  const H = rand(1800, 3500);

  function walk(p, target, energy, maxLen, stepMin = 15, stepMax = 45) {
    let len = 0;
    let x = p[0], y = p[1], z = p[2];
    while (len < maxLen) {
      let dx = target[0] - x, dy = target[1] - y, dz = target[2] - z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 30) break;
      dx /= d; dy /= d; dz /= d;
      dx += rand(-0.8, 0.8); dy += rand(-0.8, 0.8); dz += rand(-0.8, 0.8);
      const n = Math.hypot(dx, dy, dz);
      dx /= n; dy /= n; dz /= n;
      const L = rand(stepMin, stepMax);
      let nx = x + dx * L, ny = y + dy * L, nz = Math.max(0, z + dz * L);
      segs.push({
        mx: (x + nx) / 2, my: (y + ny) / 2, mz: (z + nz) / 2,
        ux: dx, uy: dy, uz: dz, len: L,
        e: energy * rand(0.5, 1.5) * ((z + nz) / 2 < 250 ? 1.8 : 1), // return stroke near ground is strongest
      });
      x = nx; y = ny; z = nz;
      len += L;
      if (z <= 0) break;
    }
    return [x, y, z];
  }

  const top = [gx + rand(-400, 400), gy + rand(-400, 400), H];
  const mainStart = segs.length;
  walk(top, [gx, gy, 0], 1, H * 2.5);
  const mainEnd = segs.length;

  const branches = 2 + Math.floor(rng() * (2 + intensity * 4));
  for (let b = 0; b < branches; b++) {
    const s = segs[mainStart + Math.floor(rng() * (mainEnd - mainStart) * 0.7)];
    if (!s) break;
    const L = rand(300, 1500);
    const tgt = [s.mx + rand(-1, 1) * L, s.my + rand(-1, 1) * L, Math.max(0, s.mz - rand(0.3, 1) * L)];
    walk([s.mx, s.my, s.mz], tgt, 0.45, L * 1.6);
  }

  if (rng() < lerp(0.9, 0.35, closeness)) {
    const hd = rand(2000, 7000);
    const ha = rng() * Math.PI * 2;
    walk(top, [top[0] + Math.cos(ha) * hd, top[1] + Math.sin(ha) * hd, H * rand(0.85, 1.1)], 0.6, hd * 1.5, 25, 60);
  }

  // ---------- 2. per-segment arrival data ----------
  let rMin = Infinity, rMax = 0;
  for (const s of segs) {
    s.r = Math.max(50, Math.hypot(s.mx, s.my, s.mz));
    rMin = Math.min(rMin, s.r);
    rMax = Math.max(rMax, s.r);
  }
  const pre = 0.05;
  const span = (rMax - rMin) / C;
  const echoDelays = [rand(0.35, 0.7), rand(0.8, 1.4), rand(1.5, 2.4)];
  const reverbTail = 5;
  const total = Math.min(28, pre + span + 0.5 + echoDelays[2] + reverbTail);
  const N = Math.ceil(total * sr);
  const dryL = new Float32Array(N);
  const dryR = new Float32Array(N);

  for (const s of segs) {
    const r = s.r;
    const vx = -s.mx / r, vy = -s.my / r, vz = -s.mz / r;
    const cos = Math.abs(s.ux * vx + s.uy * vy + s.uz * vz);
    const rad = (1 - cos * cos) ** 1.5 + 0.04;
    const amp = (s.e * (s.len / 30) * rad) / (r / 1000);
    const T = clamp((0.001 + 0.004 * (r / 1000) ** 0.5) * rand(0.6, 1.4), 0.0008, 0.025);
    const fc = 20000 / (1 + r / 250);
    const a = onePoleCoef(fc, sr);
    const h = Math.hypot(s.mx, s.my) || 1;
    const pan = clamp(s.mx / h, -1, 1) * 0.8;
    const ang = ((pan + 1) * Math.PI) / 4;
    const gL = Math.cos(ang), gR = Math.sin(ang);

    const start = Math.round((pre + (r - rMin) / C) * sr);
    const m = Math.max(2, Math.round(T * sr));
    const tail = Math.ceil((5 * sr) / (2 * Math.PI * fc));
    let y1 = 0, y2 = 0;
    for (let k = 0; k < m + tail; k++) {
      const idx = start + k;
      if (idx >= N) break;
      const x = k < m ? amp * (1 - (2 * k) / (m - 1)) : 0;
      y1 += a * (x - y1);
      y2 += a * (y1 - y2);
      dryL[idx] += y2 * gL;
      dryR[idx] += y2 * gR;
    }
  }

  // ---------- 3. rumble bed (low noise following the energy envelope) ----------
  const bedL = new Float32Array(N);
  const bedR = new Float32Array(N);
  {
    const att = onePoleCoef(1 / 0.03, sr);
    const rel = onePoleCoef(1 / 0.9, sr);
    const lpA = onePoleCoef(320, sr);
    const nL = new Brown(rng), nR = new Brown(rng);
    let env = 0, l1 = 0, l2 = 0, r1 = 0, r2 = 0;
    let dryE = 0, bedE = 0;
    for (let i = 0; i < N; i++) {
      const x = Math.abs(dryL[i]) + Math.abs(dryR[i]);
      env += (x > env ? att : rel) * (x - env);
      l1 += lpA * (nL.next() * env - l1); l2 += lpA * (l1 - l2);
      r1 += lpA * (nR.next() * env - r1); r2 += lpA * (r1 - r2);
      bedL[i] = l2; bedR[i] = r2;
      dryE += dryL[i] * dryL[i]; bedE += l2 * l2;
    }
    const k = bedE > 0 ? (lerp(1.3, 0.7, closeness) * Math.sqrt(dryE / bedE)) : 0;
    for (let i = 0; i < N; i++) { bedL[i] *= k; bedR[i] *= k; }
  }

  // ---------- 4. mix dry + bed + terrain echoes ----------
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  for (let i = 0; i < N; i++) { outL[i] = dryL[i] + bedL[i]; outR[i] = dryR[i] + bedR[i]; }
  const echoGains = [0.32, 0.2, 0.12];
  const eA = onePoleCoef(500, sr);
  for (let e = 0; e < 3; e++) {
    const d = Math.round(echoDelays[e] * sr);
    const g = echoGains[e];
    let fl = 0, fr = 0;
    for (let i = 0; i + d < N; i++) {
      fl += eA * (dryL[i] + bedL[i] - fl);
      fr += eA * (dryR[i] + bedR[i] - fr);
      // swap sides on alternate echoes – reflections come from elsewhere
      if (e & 1) { outL[i + d] += fr * g; outR[i + d] += fl * g; }
      else { outL[i + d] += fl * g; outR[i + d] += fr * g; }
    }
  }

  // ---------- 5. reverb ----------
  const rev = new FDNReverb(sr, { t60: lerp(4.5, 3, closeness), size: 2.2, damping: 2500 });
  const wet = lerp(0.6, 0.3, closeness);
  const tmp = new Float32Array(2);
  for (let i = 0; i < N; i++) {
    rev.process(outL[i], outR[i], tmp);
    outL[i] += tmp[0] * wet;
    outR[i] += tmp[1] * wet;
  }

  // ---------- 6. compressor: bring rolling rumble up relative to the crack ----------
  {
    let sum = 0, cnt = 0;
    for (let i = 0; i < N; i++) {
      const x = Math.abs(outL[i]) + Math.abs(outR[i]);
      if (x > 1e-6) { sum += x * x; cnt++; }
    }
    const thr = Math.sqrt(sum / Math.max(1, cnt));
    const ratio = 2.5; // keep some crack → rumble shape
    const att = onePoleCoef(1 / 0.004, sr);
    const rel = onePoleCoef(1 / 0.35, sr);
    let env = 0;
    for (let i = 0; i < N; i++) {
      const x = Math.abs(outL[i]) + Math.abs(outR[i]);
      env += (x > env ? att : rel) * (x - env);
      if (env > thr) {
        const g = (env / thr) ** (1 / ratio - 1);
        outL[i] *= g;
        outR[i] *= g;
      }
    }
  }

  // ---------- 7. loudness-normalise by distance, saturate peaks, trim ----------
  // (peak-normalising would let a single crack push the rumble 30 dB down)
  let e2 = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    const x = outL[i] * outL[i] + outR[i] * outR[i];
    if (x > 1e-10) { e2 += x; cnt++; }
  }
  const rms = Math.sqrt(e2 / Math.max(1, 2 * cnt)) || 1e-9;
  const targetDb = lerp(-28, -15, closeness) + lerp(-1.5, 1.5, intensity);
  const gain = 10 ** (targetDb / 20) / rms;
  const ceil = 0.95;
  for (let i = 0; i < N; i++) {
    outL[i] = ceil * Math.tanh((outL[i] * gain) / ceil);
    outR[i] = ceil * Math.tanh((outR[i] * gain) / ceil);
  }
  // trim where the tail has decayed below −75 dBFS
  const floor = 1.8e-4;
  let end = N;
  while (end > sr && Math.abs(outL[end - 1]) < floor && Math.abs(outR[end - 1]) < floor) end--;
  // 1 s linear fade at the very end
  const fadeOut = Math.min(Math.round(1.0 * sr), end);
  for (let i = end - fadeOut; i < end; i++) {
    const f = (end - i) / fadeOut;
    outL[i] *= f;
    outR[i] *= f;
  }
  const left = outL.slice(0, end);
  const right = outR.slice(0, end);

  return { left, right, sampleRate: sr, segments: segs.length, duration: end / sr };
}
