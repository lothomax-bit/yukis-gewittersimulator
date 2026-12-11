import { mulberry32, lerp, clamp01, decayMul, panInto, expInterval, SVF, Resonator } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Physically-based raindrop impact synthesis across 4 distinct surfaces.
 *
 * Key physical principles (Farnell, van den Doel, Phillips et al. 2018, Liu/Cheng 2019):
 *   1. A water drop is a soft, deformable liquid sphere — its impact force is a smooth
 *      raised-cosine pulse (0.8–3 ms), NEVER a hard-clipped white-noise click.
 *   2. Solid surfaces (glass, metal, tarp) respond through damped physical plate/membrane
 *      modes excited by that smooth force pulse, plus a gentle soft-attacked water-spread
 *      whisper (low amplitude, band-limited).
 *   3. Water surfaces (puddle + gutter) respond through a soft liquid cushion impact,
 *      a Phillips/Minnaert entrained air-bubble oscillation with a gentle upward pitch
 *      glide (12–24%), and a delicate wet splashlet — never metallic clatter or cartoon bloops.
 *   4. Generous headroom (no tanh overdrive) keeps every drop natural, cozy, and non-fatiguing.
 *
 * Surfaces: glass (window), metal (tin roof / sill), puddle (+ gutter), tarp (tent).
 */
export const SURFACES = ['glass', 'metal', 'puddle', 'tarp'];
const MAX_VOICES = 96;
const MAX_MODES = 4;
const TWO_PI = Math.PI * 2;
const PI = Math.PI;

/** Soft-attacked, band-limited noise burst (water spread / splash whisper). */
class SoftNoise {
  constructor() {
    this.svf = new SVF();
    this.env = 0; this.mul = 0; this.mode = 1; this.delay = 0;
    this.att = 1; this.attStep = 1;
  }
  /** mode: 0 lowpass, 1 bandpass (unity peak), 2 highpass */
  set(amp, tau, fc, q, mode, delay, sr, attackMs = 1.5) {
    this.env = amp; this.mul = decayMul(tau, sr); this.mode = mode; this.delay = delay;
    this.svf.reset(); this.svf.set(fc, q, sr);
    this.att = 0;
    this.attStep = 1 / Math.max(1, Math.round((attackMs * sr) / 1000));
  }
  next(noise) {
    if (this.env < 1e-5) return 0;
    if (this.delay > 0) { this.delay--; return 0; }
    if (this.att < 1) this.att = Math.min(1, this.att + this.attStep);
    this.svf.process(noise * this.env * this.att);
    this.env *= this.mul;
    return this.mode === 0 ? this.svf.lp : this.mode === 2 ? this.svf.hp : this.svf.bp * this.svf.k;
  }
}

class DropVoice {
  constructor() {
    // Smooth raised-cosine impact force pulse (excites modes + optional direct thump)
    this.pulseLen = 0; this.pulsePos = 0; this.pulseAmp = 0; this.directMix = 0;
    // Modal bank (plate/membrane resonances)
    this.modes = Array.from({ length: MAX_MODES }, () => new Resonator());
    this.modeAmp = new Float32Array(MAX_MODES);
    this.nModes = 0;
    // Soft water splash / cloth brush noise
    this.splash = new SoftNoise();
    // Minnaert entrained air bubble (puddle/gutter)
    this.bDelay = 0; this.bAmp = 0; this.bMul = 0;
    this.bAtt = 1; this.bAttStep = 1;
    this.phase = 0; this.inc = 0; this.incMul = 1;
    // Voice timing & stereo pan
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
    // Warm, short natural space reverb (different feel per surface via wet mix)
    this.reverb = new FDNReverb(sr, { t60: 0.42, size: 0.38, damping: 2200 });
    this.rv = new Float32Array(2);
    // Subtle output smoothing lowpass to prevent any harsh digital fizz
    this.outLpL = new SVF();
    this.outLpR = new SVF();
    this.outLpL.set(9500, 0.65, sr);
    this.outLpR.set(9500, 0.65, sr);
    this.next = 0;
    this.nextGutter = 0;
    this.surface = 'glass';
    this.setIntensity(0.5);
  }

  setSurface(s) {
    if (SURFACES.includes(s)) this.surface = s;
    this.setIntensity(this.intensity);
  }

  setIntensity(v) {
    const x = (this.intensity = clamp01(v));
    // Natural, sleep-friendly drop rates (no frantic popcorn!)
    const rateMul = { glass: 1.15, metal: 1.0, puddle: 0.85, tarp: 1.35 }[this.surface];
    this.rate = lerp(1.0, 11.5, x ** 1.3) * rateMul;
    this.gutterPeriod = lerp(2.8, 0.9, x);
    // Level-matched across all 4 surfaces with clean headroom (~-26 dB RMS)
    this.surfaceGain = { glass: 2.2, metal: 1.3, puddle: 2.3, tarp: 1.5 }[this.surface];
    this.wetMix = { glass: 0.14, metal: 0.22, puddle: 0.26, tarp: 0.10 }[this.surface];
  }

  _alloc(delaySamples = 0) {
    if (!this.free.length) return null;
    const id = this.free.pop();
    this.active[this.nActive++] = id;
    const v = this.voices[id];
    v.pulseLen = 0; v.pulsePos = 0; v.pulseAmp = 0; v.directMix = 0;
    v.splash.env = 0;
    for (let k = 0; k < MAX_MODES; k++) v.modes[k].reset();
    v.nModes = 0;
    v.bDelay = 0; v.bAmp = 0; v.bAtt = 1; v.bAttStep = 1;
    v.delay = delaySamples;
    return v;
  }

  _pan(v, p) {
    panInto(p, this.pan);
    v.gL = this.pan[0];
    v.gR = this.pan[1];
  }

  /** Set area-normalized smooth raised-cosine impact force pulse. */
  _pulse(v, amp, durMs, directMix = 0) {
    v.pulseLen = Math.max(4, Math.round((durMs * this.sr) / 1000));
    // Area of 0.5*(1 - cos(2*pi*u)) over pulseLen samples is 0.5*pulseLen;
    // normalize so the modal excitation energy is independent of pulseLen.
    v.pulseAmp = (amp * 2.0) / v.pulseLen;
    v.pulsePos = 0;
    v.directMix = directMix;
  }

  /** Smoothly attacked Minnaert air bubble ("plip / plop"). */
  _bubble(v, amp, f0, tau, rise, delayMs = 0, attackMs = 1.2) {
    const ms = this.sr / 1000;
    v.bDelay = Math.round(delayMs * ms);
    v.phase = 0;
    v.inc = (TWO_PI * f0) / this.sr;
    v.incMul = Math.pow(rise, 1 / Math.max(1, 2.5 * tau * this.sr));
    v.bAmp = amp;
    v.bMul = decayMul(tau, this.sr);
    v.bAtt = 0;
    v.bAttStep = 1 / Math.max(1, Math.round(attackMs * ms));
  }

  /** Subtle secondary water droplet rebound for puddle. */
  _waterRebound(pan, amp, dull) {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    const v = this._alloc(Math.round(lerp(45, 115, r()) * ms));
    if (!v) return;
    this._pan(v, Math.max(-1, Math.min(1, pan + (r() - 0.5) * 0.16)));
    this._bubble(v, amp * 0.16, lerp(1200, 2200, r()) * dull, lerp(0.005, 0.010, r()), lerp(1.12, 1.22, r()), 0, 1.0);
    v.splash.set(amp * 0.08, lerp(0.006, 0.012, r()), lerp(1300, 2400, r()) * dull, 0.5, 1, 0, sr, 1.8);
    v.life = v.delay + Math.round(55 * ms);
  }

  spawn() {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    const v = this._alloc();
    if (!v) return;
    const size = r() ** 1.5;                    // most drops small-medium, occasional fat drop
    const dist = r();                           // 0 near … 1 far
    const amp = lerp(0.32, 0.95, size) * lerp(1.0, 0.42, dist);
    const dull = lerp(1.0, 0.58, dist);         // far drops warmer
    const pan = (r() * 2 - 1) * 0.85;
    this._pan(v, pan);
    let lifeMs = 80;

    switch (this.surface) {
      case 'glass': {
        // Window pane heard from inside: soft rounded "tok / puk" on damped glass
        // Smooth 1.2–2.2 ms drop impact pulse excites damped glass body + light tap
        this._pulse(v, amp, lerp(1.1, 2.2, size), 0.04);
        const fBase = lerp(420, 260, size) * lerp(0.88, 1.12, r());
        v.modes[0].set(fBase, lerp(0.005, 0.010, size), sr);             // muffled pane thump
        v.modeAmp[0] = 0.52;
        v.modes[1].set(lerp(950, 1650, r()) * dull, lerp(0.003, 0.007, r()), sr); // damped glass body
        v.modeAmp[1] = 0.34;
        v.modes[2].set(lerp(1800, 2900, r()) * dull, lerp(0.0018, 0.004, r()), sr); // soft glass tap
        v.modeAmp[2] = 0.16;
        v.nModes = 3;
        // Very subtle wet spread whisper on glass
        v.splash.set(amp * 0.08, lerp(0.005, 0.012, size), lerp(2200, 4200, r()) * dull, 0.6, 1, Math.round(lerp(1.0, 2.5, r()) * ms), sr, 1.6);
        lifeMs = 65;
        break;
      }
      case 'metal': {
        // Rain on a tin/zinc roof: hollow metallic plate "plink / pock" (damped by water film)
        // Thin rectangular plate modal ratios: ~1.0, 1.59, 2.14, 2.72
        this._pulse(v, amp, lerp(0.9, 1.8, size), 0.03);
        const f0 = lerp(680, 340, size) * lerp(0.82, 1.18, r());
        const damp = lerp(0.014, 0.032, r());
        v.modes[0].set(f0 * 0.52, damp * 0.7, sr);                        // hollow roof cavity thud
        v.modeAmp[0] = 0.32;
        v.modes[1].set(f0, damp, sr);                                     // primary plate mode
        v.modeAmp[1] = 0.44;
        v.modes[2].set(f0 * 1.59 * lerp(0.95, 1.05, r()), damp * 0.75, sr);
        v.modeAmp[2] = 0.28 * dull;
        v.modes[3].set(f0 * 2.24 * lerp(0.95, 1.05, r()), damp * 0.48, sr);
        v.modeAmp[3] = 0.16 * dull;
        v.nModes = 4;
        // Light wet roof splatter
        v.splash.set(amp * 0.10, lerp(0.006, 0.014, size), lerp(2600, 5000, r()) * dull, 0.55, 1, Math.round(lerp(0.8, 2.5, r()) * ms), sr, 1.4);
        lifeMs = 150;
        break;
      }
      case 'tarp': {
        // Rain on a taut tent roof heard from inside: warm, cozy damped membrane "pat / pom"
        // Drumhead modal ratio: ~1.0, 1.59, 2.14 — heavily damped, muted highs!
        this._pulse(v, amp, lerp(1.6, 3.0, size), 0.06);
        const f0 = lerp(310, 165, size) * lerp(0.86, 1.14, r());
        const tau = lerp(0.009, 0.020, size);
        v.modes[0].set(f0, tau, sr);                                      // warm taut-fabric thud
        v.modeAmp[0] = 0.65;
        v.modes[1].set(f0 * 1.59 * lerp(0.94, 1.06, r()), tau * 0.65, sr); // secondary membrane mode
        v.modeAmp[1] = 0.32;
        v.modes[2].set(f0 * 2.35, tau * 0.35, sr);                        // soft fabric slap
        v.modeAmp[2] = 0.14 * dull;
        v.nModes = 3;
        // Soft muffled nylon/canvas brush (no high-freq static!)
        v.splash.set(amp * 0.12, lerp(0.005, 0.011, size), lerp(750, 1650, r()) * dull, 0.55, 1, Math.round(lerp(0.5, 1.8, r()) * ms), sr, 1.5);
        lifeMs = 105;
        break;
      }
      case 'puddle': {
        // Calm raindrops hitting a water puddle: soft liquid cushion + Phillips/Minnaert
        // entrained air bubble (gentle 14-24% rise) + delicate wet splashlet
        this._pulse(v, amp * 0.25, lerp(1.8, 3.2, size), 0.0);
        v.modes[0].set(lerp(360, 210, size), lerp(0.005, 0.010, size), sr); // soft water thump
        v.modeAmp[0] = 0.35;
        v.nModes = 1;
        // Delicate wet splashlet
        v.splash.set(amp * 0.22, lerp(0.008, 0.018, size), lerp(1200, 2500, r()) * dull, 0.5, 1, Math.round(lerp(1.2, 3.5, r()) * ms), sr, 2.0);
        // Entrained Minnaert bubble ("plip" for small drops, "plop" for larger drops)
        if (r() < 0.72) {
          const f0 = lerp(1950, 720, size ** 0.7) * lerp(0.88, 1.12, r()) * lerp(0.85, 1.0, dull);
          const tau = lerp(0.005, 0.013, size);
          const rise = lerp(1.14, 1.24, r());
          this._bubble(v, amp * lerp(0.18, 0.34, r()), f0, tau, rise, lerp(1.0, 2.8, r()), 1.1);
        }
        lifeMs = 110;
        if (size > 0.45 && r() < 0.35) this._waterRebound(pan, amp, dull);
        break;
      }
    }
    v.life = Math.round(lifeMs * ms);
  }

  /** Calm gutter drip into a puddle (larger, deeper liquid "plop"). */
  spawnGutter() {
    const r = this.rng, sr = this.sr, ms = sr / 1000;
    const v = this._alloc();
    if (!v) return;
    const amp = lerp(0.50, 0.82, r());
    const pan = 0.34 + (r() - 0.5) * 0.14;
    this._pan(v, pan);
    this._pulse(v, amp * 0.3, lerp(2.2, 3.6, r()), 0.0);
    v.modes[0].set(lerp(220, 340, r()), 0.008, sr);
    v.modeAmp[0] = 0.38;
    v.nModes = 1;
    v.splash.set(amp * 0.20, lerp(0.012, 0.022, r()), lerp(1100, 2100, r()), 0.5, 1, Math.round(lerp(1.5, 3.5, r()) * ms), sr, 2.2);
    this._bubble(v, amp * lerp(0.24, 0.38, r()), lerp(520, 920, r()), lerp(0.010, 0.018, r()), lerp(1.15, 1.25, r()), lerp(1.2, 2.8, r()), 1.3);
    v.life = Math.round(145 * ms);
    if (r() < 0.45) this._waterRebound(pan, amp * 0.75, 0.88);
  }

  process(L, R, n) {
    const r = this.rng;
    const sr = this.sr;
    const rv = this.rv;
    const g = this.surfaceGain;
    const wet = this.wetMix;
    for (let i = 0; i < n; i++) {
      if (--this.next <= 0) { this.spawn(); this.next = expInterval(r, this.rate) * sr; }
      if (this.surface === 'puddle' && --this.nextGutter <= 0) {
        this.spawnGutter();
        this.nextGutter = this.gutterPeriod * lerp(0.75, 1.25, r()) * sr;
      }

      let dl = 0, dr = 0;
      for (let k = 0; k < this.nActive; k++) {
        const v = this.voices[this.active[k]];
        if (v.delay > 0) { v.delay--; v.life--; continue; }

        // 1. Smooth raised-cosine impact force pulse
        let force = 0;
        if (v.pulsePos < v.pulseLen) {
          const u = (v.pulsePos + 0.5) / v.pulseLen;
          force = v.pulseAmp * 0.5 * (1 - Math.cos(TWO_PI * u));
          v.pulsePos++;
        }

        let s = force * v.directMix;

        // 2. Modal resonators excited by the smooth force pulse
        if (v.nModes) {
          for (let m = 0; m < v.nModes; m++) {
            s += v.modes[m].process(force * v.modeAmp[m]);
          }
        }

        // 3. Soft water spread / splash whisper
        if (v.splash.env > 1e-5) {
          s += v.splash.next(r() * 2 - 1);
        }

        // 4. Minnaert air bubble (puddle/gutter)
        if (v.bAmp > 1e-5) {
          if (v.bDelay > 0) {
            v.bDelay--;
          } else {
            if (v.bAtt < 1) v.bAtt = Math.min(1, v.bAtt + v.bAttStep);
            s += Math.sin(v.phase) * v.bAmp * v.bAtt;
            v.phase += v.inc;
            v.inc *= v.incMul;
            v.bAmp *= v.bMul;
          }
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
      this.outLpL.process((dl + rv[0] * wet) * g);
      this.outLpR.process((dr + rv[1] * wet) * g);
      L[i] += this.outLpL.lp;
      R[i] += this.outLpR.lp;
    }
  }
}
