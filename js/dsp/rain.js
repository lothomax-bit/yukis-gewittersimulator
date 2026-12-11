import { mulberry32, lerp, clamp01, decayMul, panInto, expInterval, Smoother, OnePoleLP, Pink, SVF } from './util.js';
import { FDNReverb } from './reverb.js';

/**
 * Hybrid physically-based & psychoacoustic rain generator (allocation-free).
 *
 * Built from four complementary acoustic layers:
 *  1. Near drops (physical 3-phase model, <= 96 voices):
 *     Marshall-Palmer-inspired drop size D → broadband impact transient,
 *     short delayed splash spray, and (for larger drops) a delayed, size-coupled
 *     Minnaert bubble resonance with soft onset and rising pitch. Distance
 *     controls loudness, air absorption and reverb send.
 *  2. Mid-field pitter-patter (O(1) filtered velvet / Poisson impulse banks):
 *     Heavy-tailed stochastic impulses driving warm foliage/ground and splash
 *     filter bands — thousands of virtual impacts/s at constant CPU cost.
 *  3. Far-field rain wall (McDermott-Simoncelli inspired co-modulated texture):
 *     Low-end ground/sheet body with natural stereo coherence, mid rain sheet
 *     and soft mist air band co-modulated by a fast 20–55 Hz "boiling" envelope.
 *  4. Macro dynamics & outdoor space:
 *     Slowly drifting stereo rain sheets (intensity + pan + brightness) glued
 *     together by a warm damped FDN outdoor reverb and gentle high-frequency
 *     air-absorption roll-off for comfortable long-term sleep listening.
 */
const MAX_VOICES = 96;
const TWO_PI = Math.PI * 2;

class NearDropVoice {
  constructor() {
    this.tickSvf = new SVF();
    this.splashSvf = new SVF();
    this.tickEnv = 0;
    this.tickMul = 0;
    this.splashDelay = 0;
    this.splashEnv = 0;
    this.splashMul = 0;
    // Delayed Minnaert bubble with soft attack ramp
    this.bDelay = 0;
    this.bAmp = 0;
    this.bMul = 0;
    this.bAtt = 0;
    this.bAttStep = 0;
    this.phase = 0;
    this.inc = 0;
    this.incMul = 1;
    this.gL = 0;
    this.gR = 0;
    this.rvSend = 0.35;
  }
}

export class RainGen {
  constructor(sr, seed = 1) {
    this.sr = sr;
    this.rng = mulberry32(seed);

    // 1. Near physical drop pool
    this.voices = Array.from({ length: MAX_VOICES }, () => new NearDropVoice());
    this.free = Array.from({ length: MAX_VOICES }, (_, i) => MAX_VOICES - 1 - i);
    this.active = new Int32Array(MAX_VOICES);
    this.nActive = 0;
    this.nextNear = 0;

    // 2. Mid-field O(1) filtered velvet/Poisson impulse banks
    this.nextVelL = 0;
    this.nextVelR = 0;
    this.patL = new SVF();
    this.patR = new SVF();
    this.sprL = new SVF();
    this.sprR = new SVF();

    // 3. Far-field co-modulated rain wall (each Pink called once per sample)
    this.pinkC = new Pink(this.rng);
    this.pinkL = new Pink(this.rng);
    this.pinkR = new Pink(this.rng);
    this.bodyL = new SVF();
    this.bodyR = new SVF();
    this.wallL = new SVF();
    this.wallR = new SVF();
    this.airL = new SVF();
    this.airR = new SVF();

    // Fast "boiling" micro-modulation envelopes (cross-frequency correlation)
    this.boilC = new OnePoleLP(24, sr);
    this.boilL = new OnePoleLP(42, sr);
    this.boilR = new OnePoleLP(42, sr);

    // 4. Macro dynamics (drifting stereo rain sheets)
    this.swellCore = new Smoother(1, 3.2, sr);
    this.swellPan = new Smoother(0, 2.8, sr);
    this.swellCountdown = 0;
    this.panCountdown = 0;

    // Warm outdoor reverb + gentle sleep-friendly air absorption
    this.reverb = new FDNReverb(sr, { t60: 0.72, size: 0.58, damping: 2800 });
    this.airOutL = new OnePoleLP(5600, sr);
    this.airOutR = new OnePoleLP(5600, sr);
    this.rv = new Float32Array(2);
    this.pan = new Float32Array(2);

    this.gain = 4.3;
    this.setIntensity(0.5);
  }

  setIntensity(v) {
    const x = (this.intensity = clamp01(v));
    const sr = this.sr;

    // Near physical drops
    this.rateNear = lerp(18, 175, x ** 1.35);
    this.sizeBias = lerp(2.6, 1.35, x); // heavier rain → larger drops

    // Mid-field velvet-noise pitter-patter (impulses/s per channel)
    this.rateVelvet = lerp(220, 3600, x ** 1.2);
    this.patFc = lerp(950, 1750, x);
    this.sprFc = lerp(2400, 4100, x);
    this.patL.set(this.patFc, 0.75, sr);
    this.patR.set(this.patFc * 1.03, 0.75, sr);
    this.sprL.set(this.sprFc, 0.65, sr);
    this.sprR.set(this.sprFc * 0.97, 0.65, sr);
    // Compensate filter energy slightly as impulse density increases
    this.velvetAmp = lerp(0.055, 0.145, x ** 0.9);

    // Far-field rain wall: warm coherent body + shimmering mid wall + soft mist air
    this.bodyAmp = lerp(0.045, 0.21, x ** 1.15);
    this.bodyL.set(lerp(240, 460, x), 0.7, sr);
    this.bodyR.set(lerp(240, 460, x), 0.7, sr);

    this.wallAmp = lerp(0.04, 0.18, x ** 1.1);
    this.wallL.set(lerp(850, 2100, x), 0.58, sr);
    this.wallR.set(lerp(880, 2180, x), 0.58, sr);

    this.airAmp = lerp(0.008, 0.06, x ** 1.4);
    this.airL.set(lerp(2800, 4400, x), 0.65, sr);
    this.airR.set(lerp(2900, 4500, x), 0.65, sr);

    // Boiling depth: light drizzle has finer granularity, downpour is denser & smoother
    this.boilDepth = lerp(0.28, 0.16, x);
    this.boilL.set(lerp(32, 58, x), sr);
    this.boilR.set(lerp(32, 58, x), sr);

    // Gentle output air absorption (warm & sleep-friendly)
    const outFc = lerp(4500, 6800, x);
    this.airOutL.set(outFc, sr);
    this.airOutR.set(outFc, sr);
  }

  spawnNear() {
    if (!this.free.length) return;
    const id = this.free.pop();
    const v = this.voices[id];
    const r = this.rng;
    const sr = this.sr;
    const ms = sr / 1000;

    // Marshall-Palmer-inspired drop size D in [0, 1] and distance in [0, 1]
    const D = r() ** this.sizeBias;
    const dist = r();
    const atten = 1 / (1 + 2.2 * dist);
    const air = lerp(1.0, 0.45, dist);
    const amp = (0.04 + 0.26 * (D ** 1.35)) * atten * lerp(0.7, 1.25, r());

    // Phase 1: short broadband impact transient
    const tickTau = 0.00025 + 0.0012 * D;
    const tickFc = lerp(4200, 950, D) * air * lerp(0.8, 1.2, r());
    v.tickEnv = amp;
    v.tickMul = decayMul(tickTau, sr);
    v.tickSvf.reset();
    v.tickSvf.set(tickFc, lerp(0.8, 1.8, r()), sr);

    // Phase 2: delayed splash / spray (stronger on medium-to-large drops)
    if (D > 0.15) {
      v.splashDelay = Math.round(lerp(0.6, 2.6, r()) * ms);
      v.splashEnv = amp * lerp(0.18, 0.42, D);
      v.splashMul = decayMul(0.0012 + 0.0042 * D, sr);
      v.splashSvf.reset();
      v.splashSvf.set(lerp(3400, 1400, D) * air * lerp(0.85, 1.15, r()), 0.65, sr);
    } else {
      v.splashDelay = 0;
      v.splashEnv = 0;
    }

    // Phase 3: delayed, size-coupled Minnaert bubble (subtle & warm)
    if (D > 0.28 && r() < lerp(0.05, 0.14, D)) {
      const f0 = lerp(2300, 780, D) * lerp(0.85, 1.15, r());
      const btau = lerp(0.0035, 0.011, D);
      v.bDelay = Math.round(lerp(0.6, 2.3, r()) * ms);
      v.phase = 0;
      v.inc = (TWO_PI * f0) / sr;
      v.incMul = Math.pow(lerp(1.2, 1.52, r()), 1 / (3 * btau * sr));
      v.bAmp = amp * lerp(0.12, 0.28, r());
      v.bMul = decayMul(btau, sr);
      v.bAtt = 0;
      v.bAttStep = 1 / Math.max(1, Math.round(0.35 * ms));
    } else {
      v.bDelay = 0;
      v.bAmp = 0;
    }

    panInto((r() * 2 - 1) * 0.92, this.pan);
    v.gL = this.pan[0];
    v.gR = this.pan[1];
    v.rvSend = lerp(0.22, 0.85, dist);
    this.active[this.nActive++] = id;
  }

  /** Adds n stereo samples into L/R. */
  process(L, R, n) {
    const r = this.rng;
    const sr = this.sr;
    const voices = this.voices;
    const active = this.active;
    const rv = this.rv;

    // Gentle per-block timbral drift on mid-field filters (negligible CPU)
    const drift = 1 + (this.swellCore.v - 1) * 0.35;
    this.patL.set(this.patFc * drift, 0.75, sr);
    this.patR.set(this.patFc * 1.03 * drift, 0.75, sr);

    for (let i = 0; i < n; i++) {
      // Macro dynamics: slowly drifting rain sheets across stereo field
      if (--this.swellCountdown <= 0) {
        this.swellCore.target = lerp(0.84, 1.18, r());
        this.swellCountdown = lerp(5, 13, r()) * sr;
      }
      if (--this.panCountdown <= 0) {
        this.swellPan.target = lerp(-0.14, 0.14, r());
        this.panCountdown = lerp(4, 10, r()) * sr;
      }
      const swCore = this.swellCore.next();
      const swPan = this.swellPan.next();
      const swL = swCore * (1 - swPan);
      const swR = swCore * (1 + swPan);

      // Spawn near physical drops
      if (--this.nextNear <= 0) {
        this.spawnNear();
        this.nextNear = expInterval(r, this.rateNear * swCore) * sr;
      }

      // 1. Near drops (physical 3-phase impacts)
      let nearL = 0, nearR = 0;
      let rvInL = 0, rvInR = 0;
      for (let k = 0; k < this.nActive; k++) {
        const v = voices[active[k]];
        let s = 0;

        if (v.tickEnv > 2e-5) {
          v.tickSvf.process((r() * 2 - 1) * v.tickEnv);
          s += v.tickSvf.bp * v.tickSvf.k;
          v.tickEnv *= v.tickMul;
        }
        if (v.splashEnv > 2e-5) {
          if (v.splashDelay > 0) {
            v.splashDelay--;
          } else {
            v.splashSvf.process((r() * 2 - 1) * v.splashEnv);
            s += v.splashSvf.bp * v.splashSvf.k;
            v.splashEnv *= v.splashMul;
          }
        }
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

        const sl = s * v.gL;
        const srOut = s * v.gR;
        nearL += sl;
        nearR += srOut;
        rvInL += sl * v.rvSend;
        rvInR += srOut * v.rvSend;

        if (v.tickEnv <= 2e-5 && v.splashEnv <= 2e-5 && v.bAmp <= 1e-5) {
          this.free.push(active[k]);
          active[k] = active[--this.nActive];
          k--;
        }
      }

      // 2. Mid-field O(1) filtered velvet / Poisson impulse patter
      let impPatL = 0, impSprL = 0;
      if (--this.nextVelL <= 0) {
        const a = (r() < 0.5 ? 1 : -1) * (0.25 + 0.75 * (r() ** 2.1));
        const w = r();
        impPatL = a * (1 - w * 0.65);
        impSprL = a * (0.35 + w * 0.65);
        this.nextVelL = expInterval(r, this.rateVelvet * swL) * sr;
      }
      let impPatR = 0, impSprR = 0;
      if (--this.nextVelR <= 0) {
        const a = (r() < 0.5 ? 1 : -1) * (0.25 + 0.75 * (r() ** 2.1));
        const w = r();
        impPatR = a * (1 - w * 0.65);
        impSprR = a * (0.35 + w * 0.65);
        this.nextVelR = expInterval(r, this.rateVelvet * swR) * sr;
      }
      this.patL.process(impPatL);
      this.patR.process(impPatR);
      this.sprL.process(impSprL);
      this.sprR.process(impSprR);
      const midL = (this.patL.bp * this.patL.k * 0.72 + this.sprL.bp * this.sprL.k * 0.42) * this.velvetAmp;
      const midR = (this.patR.bp * this.patR.k * 0.72 + this.sprR.bp * this.sprR.k * 0.42) * this.velvetAmp;

      // 3. Far-field co-modulated rain wall (each Pink stepped once per sample)
      const pC = this.pinkC.next();
      const pL = this.pinkL.next();
      const pR = this.pinkR.next();

      // Low body: high stereo coherence (grounded, non-phasey on headphones)
      this.bodyL.process(pC * 0.78 + pL * 0.22);
      this.bodyR.process(pC * 0.78 + pR * 0.22);

      // Mid rain sheet: wide stereo
      this.wallL.process(pC * 0.28 + pL * 0.72);
      this.wallR.process(pC * 0.28 + pR * 0.72);

      // Soft mist / high rain air: very wide stereo pink (no harsh white hiss)
      this.airL.process(pC * 0.12 + pL * 0.88);
      this.airR.process(pC * 0.12 + pR * 0.88);

      // Cross-frequency "boiling" micro-modulation (15–60 Hz)
      const bC = this.boilC.process(r() * 2 - 1);
      const bL = this.boilL.process(r() * 2 - 1);
      const bR = this.boilR.process(r() * 2 - 1);
      const modL = 1 + this.boilDepth * (0.45 * bC + 0.55 * bL);
      const modR = 1 + this.boilDepth * (0.45 * bC + 0.55 * bR);

      const farL = (
        this.bodyL.lp * this.bodyAmp
        + (this.wallL.bp * this.wallL.k * this.wallAmp + this.airL.bp * this.airL.k * this.airAmp) * modL
      ) * swL;
      const farR = (
        this.bodyR.lp * this.bodyAmp
        + (this.wallR.bp * this.wallR.k * this.wallAmp + this.airR.bp * this.airR.k * this.airAmp) * modR
      ) * swR;

      // 4. Outdoor reverb + gentle air-absorption roll-off
      this.reverb.process(rvInL + midL * 0.55, rvInR + midR * 0.55, rv);
      const dryL = nearL * swL + midL * modL + farL + rv[0] * 0.32;
      const dryR = nearR * swR + midR * modR + farR + rv[1] * 0.32;

      L[i] += Math.tanh(this.airOutL.process(dryL) * this.gain);
      R[i] += Math.tanh(this.airOutR.process(dryR) * this.gain);
    }
  }
}
