import { mulberry32, lerp, clamp, onePoleCoef, Pink, SVF } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Natural, dramatic, rolling thunder synthesizer.
 *
 * Real thunder is NOT a smooth low-passed noise mound — it is a jagged,
 * high-crest-factor sequence of distinct shock claps, tearing crackles, and
 * heavy rolling bass surges separated by brief valleys, decaying darkly
 * across the sky:
 *  1. Primary Clap / Crack (for near & mid strikes):
 *     A rapid cluster of 2–5 jagged, asymmetric broadband shock bursts with
 *     fast attacks (3–15 ms) and tearing mid-high crackle (300–3200 Hz,
 *     progressively darker with distance).
 *  2. Rolling Surge Chain (4–10 irregular sky-rolling rumbles):
 *     Staggered, overlapping low-mid & sub-bass surges (30–240 Hz) with
 *     distinct valleys between them so the thunder truly *rolls* and *booms*
 *     across the stereo field rather than humming flatly.
 *  3. Atmospheric Tail:
 *     Dark, spacious outdoor FDN reverb + 24 Hz subsonic highpass + gentle
 *     soft saturation that preserves punchy dynamics.
 *
 * Returns { left, right, sampleRate, segments, duration } (Float32Arrays).
 */
export function renderThunder(sr, { closeness = 0.5, intensity = 0.5, seed } = {}) {
  const rng = mulberry32(seed ?? Math.floor(Math.random() * 2 ** 32));
  const rand = (a, b) => lerp(a, b, rng());
  closeness = clamp(closeness, 0, 1);
  intensity = clamp(intensity, 0, 1);

  // Build an irregular sequence of physical thunder events (claps + rolling surges)
  const events = [];
  const mainPan = rand(-0.65, 0.65);

  // 1. Optional brief precursor leader crackle (for very close strikes)
  let tCursor = 0.06;
  if (closeness > 0.65 && rng() < 0.7) {
    const nPre = 2 + Math.floor(rng() * 3);
    for (let i = 0; i < nPre; i++) {
      events.push({
        t: tCursor,
        amp: rand(0.18, 0.42) * closeness,
        att: rand(0.002, 0.006),
        dec: rand(0.04, 0.11),
        fc: lerp(900, 3400, closeness) * rand(0.8, 1.25),
        sub: 0.25,
        pan: clamp(mainPan + rand(-0.2, 0.2), -0.9, 0.9),
        crackle: 0.9,
      });
      tCursor += rand(0.035, 0.11);
    }
  }

  // 2. Main thunderclap(s): 1–3 sharp, massive strikes (multi-stroke lightning)
  const nClaps = closeness > 0.3 ? (1 + (rng() < 0.65 ? 1 : 0) + (rng() < 0.25 ? 1 : 0)) : 1;
  let clapTime = tCursor;
  for (let c = 0; c < nClaps; c++) {
    const scale = c === 0 ? 1.0 : rand(0.55, 0.85);
    events.push({
      t: clapTime,
      amp: scale,
      att: lerp(0.09, 0.004, closeness ** 0.75) * rand(0.7, 1.3),
      dec: lerp(0.55, 0.24, closeness) * rand(0.8, 1.25),
      fc: lerp(240, 2900, closeness ** 1.35) * rand(0.85, 1.2),
      sub: lerp(1.1, 0.95, closeness),
      pan: clamp(mainPan + rand(-0.18, 0.18), -0.85, 0.85),
      crackle: lerp(0.08, 1.0, closeness ** 1.2),
    });
    clapTime += rand(0.16, 0.46);
  }

  // 3. Rolling thunder surges (jagged, bumpy booms rolling across the sky)
  const nRolls = 5 + Math.floor(rng() * (4 + intensity * 4));
  let rollT = tCursor + lerp(0.35, 0.22, closeness);
  for (let k = 0; k < nRolls; k++) {
    const prog = k / Math.max(1, nRolls - 1);
    // Irregular surges: sometimes a secondary loud boom erupts mid-roll!
    const surge = rng() < 0.28 ? rand(1.15, 1.55) : rand(0.45, 0.95);
    const decayEnv = Math.pow(1 - prog * 0.78, 1.25);
    events.push({
      t: rollT,
      amp: decayEnv * surge * lerp(0.95, 0.75, closeness),
      att: rand(0.04, 0.16) * (1 + prog * 0.8),
      dec: rand(0.28, 0.75) * (1 + prog * 0.7),
      fc: lerp(lerp(220, 950, closeness), lerp(110, 260, closeness), prog) * rand(0.75, 1.3),
      sub: lerp(1.25, 0.95, prog * 0.5),
      pan: clamp(mainPan * (1 - prog * 0.6) + rand(-0.55, 0.55), -0.9, 0.9),
      crackle: lerp(0.05, 0.45, closeness) * (1 - prog * 0.85),
    });
    rollT += rand(0.24, 0.82) * (1 + prog * 0.55);
  }

  const lastEventEnd = events.reduce((m, e) => Math.max(m, e.t + e.att + e.dec * 4.5), 4);
  const total = Math.min(26, Math.max(5.5, lastEventEnd + 3.2));
  const N = Math.ceil(total * sr);
  const outL = new Float32Array(N);
  const outR = new Float32Array(N);

  // Render each jagged thunder event with its own dynamic filter + tearing crackle + sub boom
  for (const ev of events) {
    const start = Math.round(ev.t * sr);
    if (start >= N) continue;
    const attN = Math.max(1, Math.round(ev.att * sr));
    const decMul = Math.exp(-1 / (ev.dec * sr));
    const len = Math.min(N - start, attN + Math.ceil(ev.dec * 5.2 * sr));

    const pink = new Pink(rng);
    const bodySvf = new SVF();
    const subSvf = new SVF();
    const crackSvf = new SVF();
    const subFc = rand(52, 82);
    subSvf.set(subFc, 0.85, sr);
    bodySvf.set(ev.fc, 0.65, sr);
    crackSvf.set(clamp(ev.fc * 1.6, 350, 3200), 0.9, sr);

    // Fast jagged micro-modulation inside the event (gives tearing/rumbling texture)
    const jagA = onePoleCoef(rand(14, 34), sr);
    let jag = 0;

    // Slight stereo width per event
    const ang = ((ev.pan + 1) * Math.PI) / 4;
    const gL = Math.cos(ang), gR = Math.sin(ang);

    let env = 0;
    for (let i = 0; i < len; i++) {
      if (i < attN) {
        env = i / attN;
      } else {
        env *= decMul;
      }

      // Dynamic filter drop as the shock wave loses high frequencies over its own decay
      if ((i & 255) === 0 && i > attN) {
        const dynFc = Math.max(95, ev.fc * (0.35 + 0.65 * env));
        bodySvf.set(dynFc, 0.65, sr);
      }

      const p = pink.next();
      const w = rng() * 2 - 1;
      jag += jagA * (Math.abs(w) - jag);
      // Irregular tearing grit (higher crest factor than flat noise)
      const grit = 0.45 + 1.35 * jag;

      bodySvf.process(p * grit);
      subSvf.process(p);

      let s = bodySvf.lp * 0.9 + subSvf.lp * 1.15 * ev.sub;

      // Tearing crackle bursts (especially on close/mid claps)
      if (ev.crackle > 0.05 && env > 0.08) {
        // Sparse sharp micro-pops inside the clap
        const spike = rng() < 0.012 ? (rng() * 2 - 1) * 2.4 : w * 0.55;
        crackSvf.process(spike);
        s += crackSvf.bp * crackSvf.k * ev.crackle * (env ** 1.3) * 0.95;
      }

      const v = s * env * ev.amp;
      // Sub is slightly more centered; mid/crack is panned
      const subMono = subSvf.lp * env * ev.amp * ev.sub * 0.35;
      outL[start + i] += v * gL + subMono;
      outR[start + i] += v * gR + subMono;
    }
  }

  // ---------- Dark, vast outdoor reverb (glues the sky without sounding boxy) ----------
  const rev = new FDNReverb(sr, { t60: lerp(4.8, 3.4, closeness), size: 2.3, damping: 850 });
  const wet = lerp(0.55, 0.32, closeness);
  const tmp = new Float32Array(2);
  for (let i = 0; i < N; i++) {
    rev.process(outL[i], outR[i], tmp);
    outL[i] += tmp[0] * wet;
    outR[i] += tmp[1] * wet;
  }

  // ---------- 24 Hz subsonic HP + gentle peak-taming ----------
  const hpA = onePoleCoef(24, sr);
  let dcL = 0, dcR = 0;
  let e2 = 0, cnt = 0;
  for (let i = 0; i < N; i++) {
    dcL += hpA * (outL[i] - dcL); outL[i] -= dcL;
    dcR += hpA * (outR[i] - dcR); outR[i] -= dcR;
    const x = outL[i] * outL[i] + outR[i] * outR[i];
    if (x > 1e-10) { e2 += x; cnt++; }
  }

  const rms = Math.sqrt(e2 / Math.max(1, 2 * cnt)) || 1e-9;
  const targetDb = lerp(-27, -16.5, closeness) + lerp(-1.5, 1.5, intensity);
  const gain = 10 ** (targetDb / 20) / rms;
  const ceil = 0.94;
  for (let i = 0; i < N; i++) {
    outL[i] = ceil * Math.tanh((outL[i] * gain) / ceil);
    outR[i] = ceil * Math.tanh((outR[i] * gain) / ceil);
  }

  // Trim quiet tail & apply smooth fade-out
  const floor = 1.8e-4;
  let end = N;
  while (end > sr * 3.5 && Math.abs(outL[end - 1]) < floor && Math.abs(outR[end - 1]) < floor) end--;
  const fadeOut = Math.min(Math.round(1.2 * sr), end);
  for (let i = end - fadeOut; i < end; i++) {
    const f = (end - i) / fadeOut;
    outL[i] *= f * f;
    outR[i] *= f * f;
  }

  const left = outL.slice(0, end);
  const right = outR.slice(0, end);
  return { left, right, sampleRate: sr, segments: events.length, duration: end / sr };
}
