import { mulberry32, lerp, clamp01, decayMul, panInto, expInterval, SVF, Resonator } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Distinct drops hitting a surface. Each drop = an impact click (band-passed
 * noise burst) exciting a small bank of modal resonators that define the
 * material, optionally plus a Minnaert bubble for water surfaces.
 *
 * Surfaces:
 *  - glass:  window pane – bright, short "tik"
 *  - metal:  tin roof / metal sill – ringing, inharmonic "tink"
 *  - puddle: puddle + gutter – bubbly "plip" and a dripping gutter "plop"
 *  - tarp:   tent / tarp – dull, low "tup", dense drumming
 */
export const SURFACES = ['glass', 'metal', 'puddle', 'tarp'];
const MAX_VOICES = 96;
const MAX_MODES = 6;
const TWO_PI = Math.PI * 2;

class DropVoice {
  constructor() {
    this.modes = Array.from({ length: MAX_MODES }, () => new Resonator());
    this.modeAmp = new Float32Array(MAX_MODES);
    this.nModes = 0;
    this.clickSvf = new SVF();
    this.clickEnv = 0; this.clickMul = 0; this.clickLP = false;
    this.bAmp = 0; this.bMul = 0; this.phase = 0; this.inc = 0; this.incMul = 1;
    this.life = 0; this.first = false; this.gL = 0; this.gR = 0;
  }
}

export class DropsGen {
  constructor(sr, seed = 2) {
    this.sr = sr;
    this.rng = mulberry32(seed);
    this.voices = Array.from({ length: MAX_VOICES }, () => new DropVoice());
    this.free = Array.from({ length: MAX_VOICES }, (_, i) => i);
    this.active = new Int32Array(MAX_VOICES);
    this.nActive = 0;
    this.pan = new Float32Array(2);
    this.reverb = new FDNReverb(sr, { t60: 0.7, size: 0.5, damping: 5000 });
    this.rv = new Float32Array(2);

    // metal "sheets": fixed inharmonic mode sets so the roof sounds coherent
    const r = this.rng;
    const ratios = [1, 1.47, 2.09, 2.56, 3.39, 4.12];
    this.sheets = Array.from({ length: 5 }, () => {
      const base = lerp(620, 1500, r());
      return ratios.map((q) => base * q * lerp(0.97, 1.03, r()));
    });

    this.next = 0;
    this.nextGutter = 0;
    this.gain = 1.3;
    this.surface = 'glass';
    this.setIntensity(0.5);
  }

  setSurface(s) {
    if (SURFACES.includes(s)) this.surface = s;
    this.setIntensity(this.intensity);
  }

  setIntensity(v) {
    const x = (this.intensity = clamp01(v));
    const mul = { glass: 1.6, metal: 1, puddle: 1.3, tarp: 2.6 }[this.surface];
    this.rate = lerp(1, 14, x ** 1.2) * mul;
    this.gutterPeriod = lerp(1.6, 0.38, x);
    // level-matched so every surface is about equally loud (measured)
    this.surfaceGain = { glass: 1.9, metal: 0.75, puddle: 1.3, tarp: 0.55 }[this.surface];
  }

  _alloc() {
    if (!this.free.length) return null;
    const id = this.free.pop();
    this.active[this.nActive++] = id;
    const v = this.voices[id];
    for (let k = 0; k < MAX_MODES; k++) v.modes[k].reset();
    v.clickSvf.reset();
    v.nModes = 0;
    v.bAmp = 0;
    v.first = true;
    return v;
  }

  _click(v, amp, fc, q, tau) {
    v.clickEnv = amp;
    v.clickMul = decayMul(tau, this.sr);
    v.clickSvf.set(fc, q, this.sr);
  }

  _bubble(v, amp, f0, tau, rise) {
    v.phase = 0;
    v.inc = (TWO_PI * f0) / this.sr;
    v.incMul = Math.pow(rise, 1 / (3 * tau * this.sr));
    v.bAmp = amp;
    v.bMul = decayMul(tau, this.sr);
  }

  _setPan(v, p) {
    panInto(p, this.pan);
    v.gL = this.pan[0];
    v.gR = this.pan[1];
  }

  spawn() {
    const v = this._alloc();
    if (!v) return;
    const r = this.rng;
    const sr = this.sr;
    const amp = lerp(0.25, 1, r() ** 1.5);
    this._setPan(v, (r() * 2 - 1) * 0.9);
    let maxTau = 0.01;

    switch (this.surface) {
      case 'glass': {
        const base = lerp(1500, 3000, r());
        const ratios = [1, 1.62, 2.43];
        const taus = [0.014, 0.009, 0.006];
        const amps = [0.45, 0.3, 0.2];
        for (let k = 0; k < 3; k++) {
          const tau = taus[k] * lerp(0.7, 1.3, r());
          v.modes[k].set(base * ratios[k] * lerp(0.97, 1.03, r()), tau, sr);
          v.modeAmp[k] = amps[k] * amp;
          maxTau = Math.max(maxTau, tau);
        }
        v.nModes = 3;
        this._click(v, amp * 0.45, lerp(2000, 5000, r()), 0.9, 0.0006);
        break;
      }
      case 'metal': {
        const sheet = this.sheets[Math.floor(r() * this.sheets.length)];
        const taus = [0.3, 0.22, 0.16, 0.12, 0.085, 0.06];
        for (let k = 0; k < 6; k++) {
          const tau = taus[k] * lerp(0.7, 1.2, r());
          v.modes[k].set(sheet[k] * lerp(0.995, 1.005, r()), tau, sr);
          v.modeAmp[k] = (amp * lerp(0.15, 1, r())) / (1 + k * 0.45) * 0.55;
          maxTau = Math.max(maxTau, tau);
        }
        v.nModes = 6;
        this._click(v, amp * 0.5, lerp(3500, 6000, r()), 1, 0.0004);
        break;
      }
      case 'puddle': {
        this._click(v, amp * 0.35, lerp(1500, 4000, r()), 0.7, 0.0015);
        if (r() < 0.8) {
          const tau = lerp(0.006, 0.02, r());
          this._bubble(v, amp * 0.55, lerp(800, 2600, r()), tau, lerp(1.3, 1.7, r()));
          maxTau = tau;
        }
        break;
      }
      case 'tarp': {
        const base = lerp(150, 260, r());
        const ratios = [1, 1.59, 2.14];
        const taus = [0.05, 0.035, 0.025];
        const amps = [1, 0.5, 0.3];
        for (let k = 0; k < 3; k++) {
          const tau = taus[k] * lerp(0.7, 1.3, r());
          v.modes[k].set(base * ratios[k], tau, sr);
          v.modeAmp[k] = amps[k] * amp * 0.9;
          maxTau = Math.max(maxTau, tau);
        }
        v.nModes = 3;
        this._click(v, amp * 0.9, lerp(500, 1100, r()), 0.7, 0.003);
        break;
      }
    }
    v.life = Math.ceil((7 * maxTau + 0.01) * sr);
  }

  /** Gutter drip into a puddle (semi-regular, louder, lower). */
  spawnGutter() {
    const v = this._alloc();
    if (!v) return;
    const r = this.rng;
    const sr = this.sr;
    const amp = lerp(0.6, 1, r());
    this._setPan(v, 0.4 + (r() - 0.5) * 0.1);
    this._click(v, amp * 0.4, lerp(900, 1600, r()), 0.8, 0.002);
    const tau = lerp(0.02, 0.04, r());
    this._bubble(v, amp * 0.75, lerp(380, 800, r()), tau, lerp(1.2, 1.4, r()));
    v.modes[0].set(lerp(120, 220, r()), 0.03, sr); // low "plop"
    v.modeAmp[0] = amp * 0.5;
    v.nModes = 1;
    v.life = Math.ceil((7 * tau + 0.01) * sr);
  }

  process(L, R, n) {
    const r = this.rng;
    const sr = this.sr;
    const rv = this.rv;
    for (let i = 0; i < n; i++) {
      if (--this.next <= 0) { this.spawn(); this.next = expInterval(r, this.rate) * sr; }
      if (this.surface === 'puddle' && --this.nextGutter <= 0) {
        this.spawnGutter();
        this.nextGutter = this.gutterPeriod * lerp(0.8, 1.2, r()) * sr;
      }

      let dl = 0, dr = 0;
      for (let k = 0; k < this.nActive; k++) {
        const v = this.voices[this.active[k]];
        let s = 0;
        // impact click
        if (v.clickEnv > 1e-5) {
          v.clickSvf.process((r() * 2 - 1) * v.clickEnv);
          s += v.clickSvf.bp * v.clickSvf.k;
          v.clickEnv *= v.clickMul;
        }
        // modal ringing (impulse excitation on the first sample)
        const x = v.first ? 1 : 0;
        for (let m = 0; m < v.nModes; m++) s += v.modes[m].process(x * v.modeAmp[m]);
        v.first = false;
        // bubble
        if (v.bAmp > 1e-5) {
          s += Math.sin(v.phase) * v.bAmp;
          v.phase += v.inc;
          v.inc *= v.incMul;
          v.bAmp *= v.bMul;
        }
        dl += s * v.gL;
        dr += s * v.gR;
        if (--v.life <= 0) {
          this.free.push(this.active[k]);
          this.active[k] = this.active[--this.nActive];
          k--;
        }
      }
      this.reverb.process(dl, dr, rv);
      const g = this.gain * this.surfaceGain;
      L[i] += Math.tanh((dl + rv[0] * 0.25) * g);
      R[i] += Math.tanh((dr + rv[1] * 0.25) * g);
    }
  }
}
