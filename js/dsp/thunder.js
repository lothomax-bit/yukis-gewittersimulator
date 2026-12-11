import { mulberry32, lerp, clamp, onePoleCoef, Pink, Brown, SVF } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Organic, physically-inspired thunder synthesizer.
 *
 * Combines 3D tortuous lightning-channel arrival timing (main stroke, branches,
 * optional horizontal spider channel and multi-stroke return flash) with
 * multi-band psychoacoustic synthesis (inspired by Fineberg, Walters & Reiss):
 *  1. Band-limited, noise-modulated segment pressure bursts (tearing crack/clap
 *     for near strikes without synthetic sawtooth/N-wave buzz)
 *  2. Deep stereo-coherent sub-bass & billowing rumble (26–95 Hz) with slow
 *     atmospheric undulation
 *  3. Warm mid-low rolling body (80–260 Hz) so distant thunder stays rich even
 *     on small speakers
 *  4. Progressively darkened, diffuse valley/cloud reflections + dark outdoor
 *     FDN reverb (no harsh discrete slap-back echoes)
 *
 * Returns { left, right, sampleRate, segments, duration } (Float32Arrays).
 */
const C = 343; // speed of sound m/s

export function renderThunder(sr, { closeness = 0.5, intensity = 0.5, seed } = {}) {
  const rng = mulberry32(seed ?? Math.floor(Math.random() * 2 ** 32));
  const rand = (a, b) => lerp(a, b, rng());
  closeness = clamp(closeness, 0, 1);
  intensity = clamp(intensity, 0, 1);

  // ---------- 1. 3D lightning geometry ----------
  const segs = [];
  const dist = lerp(8500, 320, closeness ** 0.82) * rand(0.85, 1.15);
  const az = rng() * Math.PI * 2;
  const gx = Math.cos(az) * dist;
  const gy = Math.sin(az) * dist;
  const H = rand(2000, 3800);

  function walk(p, target, energy, maxLen, stepMin = 18, stepMax = 48) {
    let len = 0;
    let x = p[0], y = p[1], z = p[2];
    while (len < maxLen) {
      let dx = target[0] - x, dy = target[1] - y, dz = target[2] - z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 35) break;
      dx /= d; dy /= d; dz /= d;
      dx += rand(-0.75, 0.75); dy += rand(-0.75, 0.75); dz += rand(-0.75, 0.75);
      const n = Math.hypot(dx, dy, dz);
      dx /= n; dy /= n; dz /= n;
      const L = rand(stepMin, stepMax);
      const nx = x + dx * L, ny = y + dy * L, nz = Math.max(0, z + dz * L);
      segs.push({
        mx: (x + nx) / 2, my: (y + ny) / 2, mz: (z + nz) / 2,
        ux: dx, uy: dy, uz: dz, len: L,
        e: energy * rand(0.55, 1.45) * ((z + nz) / 2 < 300 ? 1.6 : 1),
      });
      x = nx; y = ny; z = nz;
      len += L;
      if (z <= 0) break;
    }
    return [x, y, z];
  }

  const top = [gx + rand(-450, 450), gy + rand(-450, 450), H];
  const mainStart = segs.length;
  walk(top, [gx, gy, 0], 1, H * 2.4);
  const mainEnd = segs.length;

  const branches = 2 + Math.floor(rng() * (2 + intensity * 4));
  for (let b = 0; b < branches; b++) {
    const s = segs[mainStart + Math.floor(rng() * (mainEnd - mainStart) * 0.72)];
    if (!s) break;
    const L = rand(350, 1600);
    const tgt = [s.mx + rand(-1, 1) * L, s.my + rand(-1, 1) * L, Math.max(0, s.mz - rand(0.3, 1) * L)];
    walk([s.mx, s.my, s.mz], tgt, 0.48, L * 1.5);
  }

  if (rng() < lerp(0.92, 0.45, closeness)) {
    const hd = rand(2200, 6800);
    const ha = rng() * Math.PI * 2;
    walk(top, [top[0] + Math.cos(ha) * hd, top[1] + Math.sin(ha) * hd, H * rand(0.85, 1.1)], 0.65, hd * 1.4, 28, 65);
  }

  // ---------- 2. arrival timing & organic pressure bursts ----------
  let rMin = Infinity, rMax = 0;
  for (const s of segs) {
    s.r = Math.max(80, Math.hypot(s.mx, s.my, s.mz));
    rMin = Math.min(rMin, s.r);
    rMax = Math.max(rMax, s.r);
  }

  // Real lightning frequently has a 2nd return stroke 140–420 ms later
  const hasSecondStroke = rng() < 0.58;
  const secondDelay = hasSecondStroke ? rand(0.14, 0.42) : 0;
  const secondGain = hasSecondStroke ? rand(0.45, 0.72) : 0;

  const pre = 0.08;
  const span = (rMax - rMin) / C + secondDelay;
  const reverbTail = lerp(6.2, 4.6, closeness);
  const total = Math.min(27.5, Math.max(5.5, pre + span + 1.8 + reverbTail));
  const N = Math.ceil(total * sr);

  // Separate buffers: organic segment bursts (crack/mid) + arrival energy impulse map
  const crackL = new Float32Array(N);
  const crackR = new Float32Array(N);
  const impL = new Float32Array(N);
  const impR = new Float32Array(N);

  const strokes = hasSecondStroke
    ? [{ off: 0, g: 1 }, { off: secondDelay, g: secondGain }]
    : [{ off: 0, g: 1 }];

  for (const st of strokes) {
    const offSamples = Math.round(st.off * sr);
    for (const s of segs) {
      const r = s.r;
      const vx = -s.mx / r, vy = -s.my / r, vz = -s.mz / r;
      const cos = Math.abs(s.ux * vx + s.uy * vy + s.uz * vz);
      const rad = (1 - cos * cos) ** 1.3 + 0.08;
      const amp = (s.e * st.g * (s.len / 32) * rad) / ((r / 1000) ** 0.85);

      const h = Math.hypot(s.mx, s.my) || 1;
      const pan = clamp(s.mx / h, -1, 1) * 0.72;
      const ang = ((pan + 1) * Math.PI) / 4;
      const gL = Math.cos(ang), gR = Math.sin(ang);

      const start = Math.round((pre + (r - rMin) / C) * sr) + offSamples;
      if (start >= N) continue;

      // Feed energy envelope map for the deep rolling rumble
      impL[start] += amp * gL;
      impR[start] += amp * gR;

      // Smooth, noise-modulated pressure burst (no sawtooth buzz!)
      const fc = clamp(3200 / (1 + (r / 200) ** 1.45), 90, 2800);
      const a = onePoleCoef(fc, sr);
      const dur = clamp((0.008 + 0.014 * Math.sqrt(r / 1000)) * rand(0.7, 1.35), 0.006, 0.06);
      const m = Math.max(8, Math.round(dur * sr));
      const tail = Math.min(Math.round(0.08 * sr), Math.ceil((3 * sr) / (2 * Math.PI * fc)));
      let y1 = 0, y2 = 0;
      const pol = rng() < 0.5 ? 1 : -1;
      for (let k = 0; k < m + tail; k++) {
        const idx = start + k;
        if (idx >= N) break;
        let x = 0;
        if (k < m) {
          const u = k / m;
          // Smooth raised-sine envelope * broadband noise + gentle pressure thump
          const env = Math.sin(Math.PI * u) * Math.exp(-2.6 * u);
          const noise = rng() * 2 - 1;
          const thump = pol * Math.sin(Math.PI * 2 * u) * 0.35;
          x = amp * env * (noise * 0.85 + thump);
        }
        y1 += a * (x - y1);
        y2 += a * (y1 - y2);
        crackL[idx] += y2 * gL;
        crackR[idx] += y2 * gR;
      }
    }
  }

  // ---------- 3. multi-band billowing rumble & rolling body ----------
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);
  {
    const pinkC = new Pink(rng), pinkL = new Pink(rng), pinkR = new Pink(rng);
    const brownC = new Brown(rng);

    // Smooth energy followers: fast (rolling body) & slow (deep billowing sub)
    const fastAtt = onePoleCoef(1 / 0.035, sr);
    const fastRel = onePoleCoef(1 / 0.55, sr);
    const slowAtt = onePoleCoef(1 / 0.14, sr);
    const slowRel = onePoleCoef(1 / 1.45, sr);

    // Slow atmospheric billowing wave (0.6–2.0 Hz modulation)
    const billowA = onePoleCoef(1.4, sr);
    const billowB = onePoleCoef(0.55, sr);
    let b1 = 0, b2 = 0;

    // Sub-bass filter (26–95 Hz) & rolling low-mid body (85–260 Hz)
    const subL = new SVF(), subR = new SVF();
    const bodyL = new SVF(), bodyR = new SVF();
    subL.set(lerp(72, 92, closeness), 0.75, sr);
    subR.set(lerp(72, 92, closeness), 0.75, sr);
    bodyL.set(lerp(145, 230, closeness), 0.65, sr);
    bodyR.set(lerp(150, 238, closeness), 0.65, sr);

    // Measure peak energy of imp to normalize envelopes cleanly
    let envPeak = 1e-6;
    {
      let e = 0;
      for (let i = 0; i < N; i++) {
        const x = impL[i] + impR[i];
        e += (x > e ? fastAtt : fastRel) * (x - e);
        if (e > envPeak) envPeak = e;
      }
    }
    const invPeak = 1 / envPeak;

    // Also measure RMS of crack vs rumble for balanced mixing
    let crackE = 0, subE = 0, bodyE = 0;
    const subBufL = new Float32Array(N), subBufR = new Float32Array(N);
    const bodyBufL = new Float32Array(N), bodyBufR = new Float32Array(N);

    let fL = 0, fR = 0, sEnv = 0;
    for (let i = 0; i < N; i++) {
      const iL = impL[i] * invPeak;
      const iR = impR[i] * invPeak;
      fL += (iL > fL ? fastAtt : fastRel) * (iL - fL);
      fR += (iR > fR ? fastAtt : fastRel) * (iR - fR);
      const iSum = (iL + iR) * 0.5;
      sEnv += (iSum > sEnv ? slowAtt : slowRel) * (iSum - sEnv);

      // Billowing modulation (0.65 .. 1.45)
      b1 += billowA * ((rng() * 2 - 1) - b1);
      b2 += billowB * (b1 - b2);
      const billow = clamp(1 + b2 * 1.9, 0.55, 1.55);

      const pC = pinkC.next();
      const pL = pinkL.next();
      const pR = pinkR.next();
      const br = brownC.next();

      // Deep sub-bass: stereo-coherent chest-rumble
      const subSrc = (br * 0.65 + pC * 0.35) * (sEnv ** 0.75) * billow;
      subL.process(subSrc + pL * 0.08 * sEnv);
      subR.process(subSrc + pR * 0.08 * sEnv);
      subBufL[i] = subL.lp;
      subBufR[i] = subR.lp;

      // Rolling mid-low body: warm stereo movement
      const bEnvL = (fL ** 0.8) * billow;
      const bEnvR = (fR ** 0.8) * billow;
      bodyL.process((pC * 0.55 + pL * 0.45) * bEnvL);
      bodyR.process((pC * 0.55 + pR * 0.45) * bEnvR);
      bodyBufL[i] = bodyL.lp;
      bodyBufR[i] = bodyR.lp;

      crackE += crackL[i] * crackL[i] + crackR[i] * crackR[i];
      subE += subBufL[i] * subBufL[i] + subBufR[i] * subBufR[i];
      bodyE += bodyBufL[i] * bodyBufL[i] + bodyBufR[i] * bodyBufR[i];
    }

    const rCrack = Math.sqrt(crackE / (2 * N)) || 1;
    const rSub = Math.sqrt(subE / (2 * N)) || 1;
    const rBody = Math.sqrt(bodyE / (2 * N)) || 1;

    // Far thunder = lush deep sub + warm rolling body, almost no sharp crack
    // Near thunder = dramatic organic crack + massive sub & rolling body
    const wCrack = lerp(0.12, 0.95, closeness ** 1.35) / rCrack;
    const wBody = lerp(0.85, 0.72, closeness) / rBody;
    const wSub = lerp(1.15, 1.0, closeness) / rSub;

    for (let i = 0; i < N; i++) {
      outL[i] = crackL[i] * wCrack + bodyBufL[i] * wBody + subBufL[i] * wSub;
      outR[i] = crackR[i] * wCrack + bodyBufR[i] * wBody + subBufR[i] * wSub;
    }
  }

  // ---------- 4. diffuse, progressively darkened valley/cloud reflections ----------
  const reflDelays = [
    rand(0.32, 0.55),
    rand(0.75, 1.25),
    rand(1.45, 2.15),
    rand(2.3, 3.3),
  ];
  const reflGains = [0.34, 0.24, 0.16, 0.1];
  const reflFcs = [260, 190, 140, 105];
  const dryCopyL = outL.slice();
  const dryCopyR = outR.slice();

  for (let e = 0; e < reflDelays.length; e++) {
    const d = Math.round(reflDelays[e] * sr);
    const g = reflGains[e];
    const lp = onePoleCoef(reflFcs[e], sr);
    let fl1 = 0, fl2 = 0, fr1 = 0, fr2 = 0;
    for (let i = 0; i + d < N; i++) {
      fl1 += lp * (dryCopyL[i] - fl1); fl2 += lp * (fl1 - fl2);
      fr1 += lp * (dryCopyR[i] - fr1); fr2 += lp * (fr1 - fr2);
      if (e & 1) {
        outL[i + d] += fr2 * g;
        outR[i + d] += fl2 * g;
      } else {
        outL[i + d] += fl2 * g;
        outR[i + d] += fr2 * g;
      }
    }
  }

  // ---------- 5. vast, dark outdoor reverb ----------
  const rev = new FDNReverb(sr, { t60: lerp(6.0, 4.2, closeness), size: 2.5, damping: 720 });
  const wet = lerp(0.68, 0.42, closeness);
  const tmp = new Float32Array(2);
  for (let i = 0; i < N; i++) {
    rev.process(outL[i], outR[i], tmp);
    outL[i] += tmp[0] * wet;
    outR[i] += tmp[1] * wet;
  }

  // ---------- 6. subsonic DC highpass (24 Hz) + gentle bus compressor ----------
  {
    const hpA = onePoleCoef(24, sr);
    let dcL = 0, dcR = 0;
    let sum = 0, cnt = 0;
    for (let i = 0; i < N; i++) {
      dcL += hpA * (outL[i] - dcL); outL[i] -= dcL;
      dcR += hpA * (outR[i] - dcR); outR[i] -= dcR;
      const x = Math.abs(outL[i]) + Math.abs(outR[i]);
      if (x > 1e-6) { sum += x * x; cnt++; }
    }
    const thr = Math.sqrt(sum / Math.max(1, cnt)) * 1.1;
    const ratio = 2.4;
    const att = onePoleCoef(1 / 0.008, sr);
    const rel = onePoleCoef(1 / 0.4, sr);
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

  // ---------- 7. loudness-normalise by distance, warm saturation, trim ----------
  let e2 = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    const x = outL[i] * outL[i] + outR[i] * outR[i];
    if (x > 1e-10) { e2 += x; cnt++; }
  }
  const rms = Math.sqrt(e2 / Math.max(1, 2 * cnt)) || 1e-9;
  const targetDb = lerp(-27, -16, closeness) + lerp(-1.5, 1.5, intensity);
  const gain = 10 ** (targetDb / 20) / rms;
  const ceil = 0.94;
  for (let i = 0; i < N; i++) {
    outL[i] = ceil * Math.tanh((outL[i] * gain) / ceil);
    outR[i] = ceil * Math.tanh((outR[i] * gain) / ceil);
  }

  // trim where tail has decayed below -75 dBFS
  const floor = 1.8e-4;
  let end = N;
  while (end > sr * 3.5 && Math.abs(outL[end - 1]) < floor && Math.abs(outR[end - 1]) < floor) end--;
  const fadeOut = Math.min(Math.round(1.4 * sr), end);
  for (let i = end - fadeOut; i < end; i++) {
    const f = (end - i) / fadeOut;
    outL[i] *= f * f;
    outR[i] *= f * f;
  }

  const left = outL.slice(0, end);
  const right = outR.slice(0, end);
  return { left, right, sampleRate: sr, segments: segs.length, duration: end / sr };
}
