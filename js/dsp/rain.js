import { mulberry32, lerp, clamp01, decayMul, panInto, expInterval, Smoother, Pink, SVF } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Rain, built from thousands of individual drop impacts per second:
 *
 *  - near drops: distinct, varied clicks (band-passed noise bursts with random
 *    size/brightness/pan); some create a Minnaert bubble "plink" (rising sine)
 *  - mid drops:  a dense cloud of quieter, duller impacts – the "pitter-patter"
 *  - wash:       low-level pink noise for the far-away drops
 *  - sizzle:     bright hiss that only appears in heavy rain
 *  - a short outdoor reverb glues everything together
 *
 * Intensity scales drop rates (≈130 → 4000 drops/s), drop size and wash.
 */
const MAX_VOICES = 512;
const TWO_PI = Math.PI * 2;

class DropVoice {
  constructor() {
    this.svf = new SVF();
    this.env = 0; this.mul = 0; this.gL = 0; this.gR = 0;
    this.bAmp = 0; this.bMul = 0; this.phase = 0; this.inc = 0; this.incMul = 1;
  }
}

export class RainGen {
  constructor(sr, seed = 1) {
    this.sr = sr;
    this.rng = mulberry32(seed);
    this.voices = Array.from({ length: MAX_VOICES }, () => new DropVoice());
    this.free = Array.from({ length: MAX_VOICES }, (_, i) => MAX_VOICES - 1 - i);
    this.active = new Int32Array(MAX_VOICES);
    this.nActive = 0;

    this.pinkL = new Pink(this.rng);
    this.pinkR = new Pink(this.rng);
    this.washL = new SVF();
    this.washR = new SVF();
    this.sizL = new SVF();
    this.sizR = new SVF();
    this.bodyL = new SVF();
    this.bodyR = new SVF();
    this.swell = new Smoother(1, 2.5, sr);
    this.swellCountdown = 0;

    this.reverb = new FDNReverb(sr, { t60: 0.8, size: 0.6, damping: 3500 });
    this.rv = new Float32Array(2);
    this.pan = new Float32Array(2);

    this.nextNear = 0;
    this.nextMid = 0;
    this.gain = 3;
    this.setIntensity(0.5);
  }

  setIntensity(v) {
    const x = (this.intensity = clamp01(v));
    const sr = this.sr;
    this.rateNear = lerp(25, 320, x ** 1.3);
    this.rateMid = lerp(400, 5000, x ** 1.2);
    this.sizeBias = lerp(2.4, 1.3, x); // heavier rain → bigger drops
    this.washAmp = lerp(0.04, 0.12, x);
    this.washL.set(lerp(900, 3000, x), 0.6, sr);
    this.washR.set(lerp(900, 3000, x), 0.6, sr);
    this.bodyAmp = lerp(0.03, 0.14, x);
    this.bodyL.set(lerp(350, 550, x), 0.8, sr);
    this.bodyR.set(lerp(350, 550, x), 0.8, sr);
    this.sizAmp = lerp(0, 0.03, x * x);
    this.sizL.set(7000, 0.7, sr);
    this.sizR.set(7000, 0.7, sr);
  }

  spawn(near) {
    if (!this.free.length) return;
    const id = this.free.pop();
    const v = this.voices[id];
    const r = this.rng;
    const sr = this.sr;
    const s = r() ** this.sizeBias; // 0 = tiny, 1 = big drop

    let amp, tau, fc, q, pan;
    if (near) {
      amp = (0.05 + 0.3 * s ** 1.3) * lerp(0.6, 1.3, r());
      tau = 0.0004 + 0.0025 * s;
      fc = lerp(5500, 900, s) * lerp(0.75, 1.3, r());
      q = lerp(1, 3, r());
      pan = (r() * 2 - 1) * 0.95;
    } else {
      amp = (0.035 + 0.12 * s) * lerp(0.6, 1.3, r());
      tau = 0.0003 + 0.0014 * s;
      fc = lerp(3800, 700, s) * lerp(0.8, 1.25, r());
      q = lerp(0.7, 1.8, r());
      pan = r() * 2 - 1;
    }
    v.env = amp;
    v.mul = decayMul(tau, sr);
    v.svf.reset();
    v.svf.set(fc, q, sr);
    panInto(pan, this.pan);
    v.gL = this.pan[0];
    v.gR = this.pan[1];

    if (near && r() < 0.12) {
      // Minnaert bubble: f ≈ 3.26 / radius; rises in pitch while decaying
      const f0 = lerp(900, 3800, r());
      const btau = lerp(0.004, 0.013, r());
      v.phase = 0;
      v.inc = (TWO_PI * f0) / sr;
      v.incMul = Math.pow(lerp(1.3, 1.7, r()), 1 / (3 * btau * sr));
      v.bAmp = amp * lerp(0.2, 0.5, r());
      v.bMul = decayMul(btau, sr);
    } else {
      v.bAmp = 0;
    }
    this.active[this.nActive++] = id;
  }

  /** Adds n stereo samples into L/R. */
  process(L, R, n) {
    const r = this.rng;
    const sr = this.sr;
    const voices = this.voices;
    const active = this.active;
    const rv = this.rv;
    for (let i = 0; i < n; i++) {
      if (--this.nextNear <= 0) { this.spawn(true); this.nextNear = expInterval(r, this.rateNear) * sr; }
      if (--this.nextMid <= 0) { this.spawn(false); this.nextMid = expInterval(r, this.rateMid) * sr; }
      if (--this.swellCountdown <= 0) {
        this.swell.target = lerp(0.8, 1.2, r());
        this.swellCountdown = lerp(4, 12, r()) * sr;
      }
      const sw = this.swell.next();

      // drops
      let dl = 0, dr = 0;
      for (let k = 0; k < this.nActive; k++) {
        const v = voices[active[k]];
        v.svf.process((r() * 2 - 1) * v.env);
        let s = v.svf.bp * v.svf.k;
        v.env *= v.mul;
        if (v.bAmp > 1e-5) {
          s += Math.sin(v.phase) * v.bAmp;
          v.phase += v.inc;
          v.inc *= v.incMul;
          v.bAmp *= v.bMul;
        }
        dl += s * v.gL;
        dr += s * v.gR;
        if (v.env < 2e-5 && v.bAmp <= 1e-5) {
          this.free.push(active[k]);
          active[k] = active[--this.nActive];
          k--;
        }
      }

      // far wash + low body (water on the ground) + sizzle
      this.washL.process(this.pinkL.next());
      this.washR.process(this.pinkR.next());
      this.bodyL.process(this.pinkL.next());
      this.bodyR.process(this.pinkR.next());
      this.sizL.process(r() * 2 - 1);
      this.sizR.process(r() * 2 - 1);
      const wl = (this.washL.lp * this.washAmp + this.bodyL.bp * this.bodyL.k * this.bodyAmp
        + this.sizL.bp * this.sizL.k * this.sizAmp) * sw;
      const wr = (this.washR.lp * this.washAmp + this.bodyR.bp * this.bodyR.k * this.bodyAmp
        + this.sizR.bp * this.sizR.k * this.sizAmp) * sw;

      this.reverb.process(dl, dr, rv);
      L[i] += Math.tanh((dl * sw + rv[0] * 0.35 + wl) * this.gain);
      R[i] += Math.tanh((dr * sw + rv[1] * 0.35 + wr) * this.gain);
    }
  }
}
