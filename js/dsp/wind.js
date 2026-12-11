import { mulberry32, lerp, clamp01, panInto, Smoother, Pink, Brown, SVF, onePoleCoef } from './util.js';

/**
 * Wind: two resonant noise bands (left/right) whose centre frequency, Q and
 * level follow a smoothed random walk → gusts. Intensity increases gust depth,
 * gust frequency and resonance (howl).
 */
const BLOCK = 64;

export class WindGen {
  constructor(sr, seed = 3) {
    this.sr = sr;
    this.rng = mulberry32(seed);
    const r = this.rng;
    this.bands = [-0.55, 0.55].map((p, idx) => {
      const g = panInto(p, new Float32Array(2));
      return {
        noise: idx ? new Pink(r) : new Brown(r),
        svf: new SVF(),
        lp: 0,
        gL: g[0], gR: g[1],
        gust: 0.3, target: 0.3, countdown: 0,
        freq: new Smoother(400, 0.6, sr / BLOCK),
        q: new Smoother(1.5, 0.6, sr / BLOCK),
        level: new Smoother(0, 0.6, sr),
        makeup: idx ? 1.6 : 3.2,
      };
    });
    this.lpK = onePoleCoef(2500, sr);
    this.counter = 0;
    this.gain = 1;
    this.setIntensity(0.5);
  }

  setIntensity(v) { this.intensity = clamp01(v); }

  _control() {
    const i = this.intensity;
    const r = this.rng;
    const dt = BLOCK / this.sr;
    for (const b of this.bands) {
      b.countdown -= dt;
      if (b.countdown <= 0) {
        b.target = r() ** lerp(1.6, 0.7, i);
        b.countdown = lerp(lerp(6, 2, i), lerp(14, 6, i), r());
      }
      // the original ran this smoothing at 10 Hz; scale for block rate
      b.gust += (b.target - b.gust) * lerp(0.015, 0.04, i) * (dt * 10);
      const g = b.gust;
      b.freq.target = lerp(180, 320, i) + g * lerp(250, 900, i);
      b.q.target = lerp(1.2, 4, i) * (0.7 + g * 0.6);
      b.level.target = (lerp(0.25, 0.45, i) + g * lerp(0.25, 0.75, i)) * b.makeup;
      b.svf.set(b.freq.next(), b.q.next(), this.sr);
    }
  }

  process(L, R, n) {
    for (let i = 0; i < n; i++) {
      if (this.counter-- <= 0) { this._control(); this.counter = BLOCK; }
      let l = 0, rr = 0;
      for (const b of this.bands) {
        b.svf.process(b.noise.next());
        b.lp += (b.svf.bp * b.svf.k - b.lp) * this.lpK;
        const s = b.lp * b.level.next();
        l += s * b.gL;
        rr += s * b.gR;
      }
      L[i] += l * this.gain;
      R[i] += rr * this.gain;
    }
  }
}
