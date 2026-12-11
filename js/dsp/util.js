/**
 * Small, allocation-free DSP helpers shared by all generators.
 * Pure JS – runs in an AudioWorklet, the main thread and Node.
 */

/** Seeded PRNG (mulberry32). Returns a function → [0, 1). */
export function mulberry32(seed = 1) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const clamp01 = (v) => clamp(Number(v) || 0, 0, 1);

/** Per-sample multiplier for an exponential decay with time constant tau (s). */
export const decayMul = (tau, sr) => Math.exp(-1 / (Math.max(tau, 1e-5) * sr));

/** One-pole lowpass coefficient. */
export const onePoleCoef = (fc, sr) => 1 - Math.exp((-2 * Math.PI * fc) / sr);

/** Constant-power pan, p in [-1, 1] → [gainL, gainR] written into `out`. */
export function panInto(p, out) {
  const a = ((clamp(p, -1, 1) + 1) * Math.PI) / 4;
  out[0] = Math.cos(a);
  out[1] = Math.sin(a);
  return out;
}

/** Exponential inter-arrival time (s) for a Poisson process with `rate` events/s. */
export const expInterval = (rng, rate) => -Math.log(1 - rng()) / Math.max(rate, 1e-6);

/** Linear smoother towards a target (per-sample one-pole). */
export class Smoother {
  constructor(value, timeSec, sr) {
    this.v = value;
    this.target = value;
    this.k = 1 - Math.exp(-1 / (timeSec * sr));
  }
  next() {
    this.v += (this.target - this.v) * this.k;
    return this.v;
  }
}

/** Lightweight one-pole lowpass filter (allocation-free). */
export class OnePoleLP {
  constructor(fc = 1000, sr = 48000) {
    this.y = 0;
    this.k = 1;
    this.set(fc, sr);
  }
  set(fc, sr) {
    this.k = onePoleCoef(Math.min(fc, sr * 0.45), sr);
  }
  reset() { this.y = 0; }
  process(x) {
    this.y += (x - this.y) * this.k;
    return this.y;
  }
}

/** Pink noise (Paul Kellet, refined). */
export class Pink {
  constructor(rng) {
    this.rng = rng;
    this.b0 = this.b1 = this.b2 = this.b3 = this.b4 = this.b5 = this.b6 = 0;
  }
  next() {
    const w = this.rng() * 2 - 1;
    this.b0 = 0.99886 * this.b0 + w * 0.0555179;
    this.b1 = 0.99332 * this.b1 + w * 0.0750759;
    this.b2 = 0.969 * this.b2 + w * 0.153852;
    this.b3 = 0.8665 * this.b3 + w * 0.3104856;
    this.b4 = 0.55 * this.b4 + w * 0.5329522;
    this.b5 = -0.7616 * this.b5 - w * 0.016898;
    const out = (this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + w * 0.5362) * 0.11;
    this.b6 = w * 0.115926;
    return out;
  }
}

/** Brown noise (leaky integrated white). */
export class Brown {
  constructor(rng) { this.rng = rng; this.y = 0; }
  next() {
    this.y = (this.y + 0.02 * (this.rng() * 2 - 1)) / 1.02;
    return this.y * 3.5;
  }
}

/**
 * Topology-preserving state variable filter (Zavalishin).
 * After process(): .lp, .bp, .hp hold the outputs.
 */
export class SVF {
  constructor() { this.ic1 = 0; this.ic2 = 0; this.lp = 0; this.bp = 0; this.hp = 0; this.set(1000, 0.707, 48000); }
  set(fc, q, sr) {
    const g = Math.tan((Math.PI * Math.min(fc, sr * 0.45)) / sr);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
  reset() { this.ic1 = this.ic2 = 0; }
  process(v0) {
    const v3 = v0 - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2;
    this.bp = v1;
    this.hp = v0 - this.k * v1 - v2;
    return v1;
  }
}

/**
 * Two-pole resonator (modal mode). Excite with x, rings at `freq` with decay tau.
 * Output is roughly gain-normalised so an impulse of 1 gives peak ≈ 1.
 */
export class Resonator {
  constructor() { this.y1 = 0; this.y2 = 0; this.c1 = 0; this.c2 = 0; this.g = 0; }
  set(freq, tau, sr) {
    const r = Math.exp(-1 / (tau * sr));
    const w = (2 * Math.PI * freq) / sr;
    this.c1 = 2 * r * Math.cos(w);
    this.c2 = -r * r;
    this.g = Math.sin(w); // unit impulse → peak ≈ 1, independent of decay
  }
  reset() { this.y1 = this.y2 = 0; }
  process(x) {
    const y = this.g * x + this.c1 * this.y1 + this.c2 * this.y2;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}
