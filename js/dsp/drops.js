import { mulberry32, lerp, clamp01, decayMul, panInto, expInterval, SVF, Resonator } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Distinct drops hitting a surface.
 *
 * A real drop is mostly *noise*, not a tone:
 *   1. tick    – a sub-millisecond broadband impact transient
 *   2. splash  – a few ms later, a short high-frequency hiss of water spraying
 *   3. body    – the surface's short, heavily damped response (band-limited noise,
 *                optionally a hint of 1–3 random, quickly decaying modes)
 *   4. micro   – 0–3 tiny secondary droplets landing 10–90 ms later
 *   5. bubble  – for water surfaces only, sometimes a short rising "plip"
 * Every drop gets a random size and distance (distance = quieter and duller),
 * and every mode frequency is random per drop – so nothing ever rings like a bell.
 *
 * Surfaces: glass (window), metal (tin roof / sill), puddle (+ gutter), tarp.
 */
export const SURFACES = ['glass', 'metal', 'puddle', 'tarp'];
const MAX_VOICES = 160;
const MAX_MODES = 3;
const TWO_PI = Math.PI * 2;

/** One noise component: enveloped white noise through an SVF. */
class NoiseBurst {
  constructor() { this.svf = new SVF(); this.env = 0; this.mul = 0; this.mode = 1; this.delay = 0; }
  /** mode: 0 lowpass, 1 bandpass (unity peak), 2 highpass */
  set(amp, tau, fc, q, mode, delay, sr) {
    this.env = amp; this.mul = decayMul(tau, sr); this.mode = mode; this.delay = delay;
    this.svf.reset(); this.svf.set(fc, q, sr);
  }
  next(noise) {
    if (this.env < 1e-5) return 0;
    if (this.delay > 0) { this.delay--; return 0; }
    this.svf.process(noise * this.env);
    this.env *= this.mul;
    return this.mode === 0 ? this.svf.lp : this.mode === 2 ? this.svf.hp : this.svf.bp * this.svf.k;
  }
}

class DropVoice {
  constructor() {
    this.tick = new NoiseBurst();
    this.splash = new NoiseBurst();
    this.body = new NoiseBurst();
    this.modes = Array.from({ length: MAX_MODES }, () => new Resonator());
    this.modeAmp = new Float32Array(MAX_MODES);
    this.nModes = 0;
    this.exEnv = 0; this.exMul = 0;
    this.bAmp = 0; this.bMul = 0; this.phase = 0; this.inc = 0; this.incMul = 1;
    this.delay = 0; this.life = 0; this.gL = 0; this.gR = 0;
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
    this.reverb = new FDNReverb(sr, { t60: 0.5, size: 0.45, damping: 6000 });
    this.rv = new Float32Array(2);
    this.next = 0;
    this.nextGutter = 0;
    this.gain = 4;
    this.surface = 'glass';
    this.setIntensity(0.5);
  }

  setSurface(s) {
    if (SURFACES.includes(s)) this.surface = s;
    this.setIntensity(this.intensity);
  }

  setIntensity(v) {
    const x = (this.intensity = clamp01(v));
    const mul = { glass: 1.6, metal: 1.2, puddle: 1.3, tarp: 2.4 }[this.surface];
    this.rate = lerp(1.2, 16, x ** 1.2) * mul;
    this.gutterPeriod = lerp(1.6, 0.38, x);
    // level-matched so every surface is about equally loud (measured)
    this.surfaceGain = { glass: 1.7, metal: 1.25, puddle: 0.95, tarp: 1.5 }[this.surface];
  }

  _alloc(delaySamples = 0) {
    if (!this.free.length) return null;
    const id = this.free.pop();
    this.active[this.nActive++] = id;
    const v = this.voices[id];
    v.tick.env = v.splash.env = v.body.env = 0;
    for (let k = 0; k < MAX_MODES; k++) v.modes[k].reset();
    v.nModes = 0;
    v.exEnv = 0;
    v.bAmp = 0;
    v.delay = delaySamples;
    return v;
  }

  _pan(v, p) {
    panInto(p, this.pan);
    v.gL = this.pan[0];
    v.gR = this.pan[1];
  }

  /** Short, noise-excited modes with random frequencies (a hint of material). */
  _modes(v, n, fLo, fHi, tauLo, tauHi, amp) {
    const r = this.rng, sr = this.sr;
    for (let k = 0; k < n; k++) {
      v.modes[k].set(lerp(fLo, fHi, r()), lerp(tauLo, tauHi, r()), sr);
      v.modeAmp[k] = amp * lerp(0.5, 1, r());
    }
    v.nModes = n;
    v.exEnv = 1;
    v.exMul = decayMul(0.0004, sr);
  }

  _bubble(v, amp, f0, tau, rise) {
    v.phase = 0;
    v.inc = (TWO_PI * f0) / this.sr;
    v.incMul = Math.pow(rise, 1 / (3 * tau * this.sr));
    v.bAmp = amp;
    v.bMul = decayMul(tau, this.sr);
  }

  /** Tiny secondary droplets from the splash. */
  _micro(count, pan, amp, dull) {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    for (let i = 0; i < count; i++) {
      const v = this._alloc(Math.round(lerp(10, 90, r()) * ms));
      if (!v) return;
      this._pan(v, Math.max(-1, Math.min(1, pan + (r() - 0.5) * 0.3)));
      v.tick.set(amp * lerp(0.08, 0.25, r()), lerp(0.0001, 0.00025, r()), lerp(3500, 8000, r()) * dull, 0.7, 1, 0, sr);
      v.life = v.delay + Math.round(8 * ms);
    }
  }

  spawn() {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    const v = this._alloc();
    if (!v) return;
    const size = r() ** 1.6;                    // most drops small
    const dist = r();                           // 0 near … 1 far
    const amp = lerp(0.45, 1, size) * lerp(1, 0.5, dist);
    const dull = lerp(1, 0.6, dist);            // far drops lose highs
    const pan = (r() * 2 - 1) * 0.9;
    this._pan(v, pan);
    let lifeMs = 40;
    let micro = 0;

    switch (this.surface) {
      case 'glass': {
        // sharp "tik" on the pane, tiny low pane thump, light spray
        v.tick.set(amp, lerp(0.00025, 0.0006, r()), lerp(1800, 4200, r()) * dull, 0.8, 1, 0, sr);
        v.body.set(amp * 0.4, lerp(0.004, 0.009, r()), lerp(350, 800, r()), 0.8, 1, 0, sr);
        v.splash.set(amp * 0.12, lerp(0.003, 0.008, r()), lerp(4000, 7000, r()) * dull, 0.6, 1, Math.round(lerp(1, 4, r()) * ms), sr);
        if (r() < 0.5) this._modes(v, 2, 1800, 4500, 0.002, 0.006, amp * 0.06);
        micro = Math.floor(r() * 3);
        lifeMs = 60;
        break;
      }
      case 'metal': {
        // bright "tsk/tink": click + metallic noisy sheen + a very short random ring
        v.tick.set(amp, lerp(0.0002, 0.0005, r()), lerp(2500, 6000, r()) * dull, 0.8, 1, 0, sr);
        v.body.set(amp * 0.4, lerp(0.006, 0.014, r()), lerp(1500, 3500, r()) * dull, 1.2, 1, 0, sr);
        v.splash.set(amp * 0.18, lerp(0.004, 0.01, r()), lerp(4500, 8000, r()) * dull, 0.6, 1, Math.round(lerp(1, 4, r()) * ms), sr);
        this._modes(v, 3, 1200, 4200, 0.005, 0.018, amp * 0.035);
        micro = Math.floor(r() * 4);
        lifeMs = 150;
        break;
      }
      case 'puddle': {
        // "plitsch": soft impact, splashy hiss, small water body, sometimes a short bubble
        v.tick.set(amp * 0.6, lerp(0.0003, 0.0008, r()), lerp(1500, 4000, r()) * dull, 0.7, 1, 0, sr);
        v.body.set(amp * 0.45, lerp(0.005, 0.012, r()), lerp(500, 1100, r()), 0.8, 1, 0, sr);
        v.splash.set(amp * 0.28, lerp(0.006, 0.016, r()), lerp(2500, 5000, r()) * dull, 0.6, 1, Math.round(lerp(0.5, 3, r()) * ms), sr);
        if (r() < 0.45) {
          const tau = lerp(0.003, 0.009, r());
          this._bubble(v, amp * lerp(0.15, 0.35, r()), lerp(900, 3000, r()), tau, lerp(1.2, 1.5, r()));
        }
        micro = Math.floor(r() * 3);
        lifeMs = 80;
        break;
      }
      case 'tarp': {
        // taut fabric "pat": mid-band impact, short membrane thump, little spray
        v.tick.set(amp, lerp(0.0004, 0.001, r()), lerp(1000, 2600, r()) * dull, 0.5, 1, 0, sr);
        v.body.set(amp * 0.35, lerp(0.006, 0.012, r()), lerp(450, 900, r()), 0.5, 1, 0, sr);
        v.splash.set(amp * 0.1, lerp(0.003, 0.007, r()), lerp(2000, 4000, r()) * dull, 0.6, 1, Math.round(lerp(1, 3, r()) * ms), sr);
        micro = r() < 0.3 ? 1 : 0;
        lifeMs = 90;
        break;
      }
    }
    v.life = Math.round(lifeMs * ms);
    if (micro) this._micro(micro, pan, amp, dull);
  }

  /** Gutter drip into a puddle (semi-regular, a little louder and lower). */
  spawnGutter() {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    const v = this._alloc();
    if (!v) return;
    const amp = lerp(0.6, 0.9, r());
    const pan = 0.4 + (r() - 0.5) * 0.1;
    this._pan(v, pan);
    v.tick.set(amp * 0.5, lerp(0.0005, 0.001, r()), lerp(1200, 2500, r()), 0.7, 1, 0, sr);
    v.body.set(amp * 0.45, lerp(0.008, 0.015, r()), lerp(400, 800, r()), 0.7, 0, 0, sr);
    v.splash.set(amp * 0.4, lerp(0.01, 0.025, r()), lerp(2500, 6000, r()), 0.6, 1, Math.round(lerp(1, 4, r()) * ms), sr);
    if (r() < 0.6) this._bubble(v, amp * lerp(0.2, 0.35, r()), lerp(600, 1400, r()), lerp(0.006, 0.014, r()), lerp(1.15, 1.35, r()));
    v.life = Math.round(120 * ms);
    this._micro(1 + Math.floor(r() * 3), pan, amp, 1);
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
        if (v.delay > 0) { v.delay--; v.life--; continue; }
        let s = v.tick.next(r() * 2 - 1) + v.splash.next(r() * 2 - 1) + v.body.next(r() * 2 - 1);
        if (v.nModes) {
          const x = v.exEnv > 1e-4 ? (r() * 2 - 1) * v.exEnv : 0;
          v.exEnv *= v.exMul;
          for (let m = 0; m < v.nModes; m++) s += v.modes[m].process(x * v.modeAmp[m]);
        }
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
      L[i] += Math.tanh((dl + rv[0] * 0.18) * g);
      R[i] += Math.tanh((dr + rv[1] * 0.18) * g);
    }
  }
}
