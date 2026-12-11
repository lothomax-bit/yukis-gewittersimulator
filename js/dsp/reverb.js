/**
 * Feedback-delay-network reverb (8 lines, Hadamard mixing, damped).
 * Stereo in → stereo out (wet only). Allocation happens in the constructor.
 */
const BASE_MS = [29.7, 37.1, 41.1, 43.7, 53.0, 59.3, 67.1, 73.3];

export class FDNReverb {
  /**
   * @param {number} sr
   * @param {{t60?: number, size?: number, damping?: number}} opts
   *   t60: decay time (s), size: scales delay lengths, damping: lowpass Hz in loop
   */
  constructor(sr, { t60 = 2, size = 1, damping = 4000 } = {}) {
    this.sr = sr;
    this.lines = BASE_MS.map((ms) => {
      const len = Math.max(8, Math.round((ms * size * sr) / 1000));
      return { buf: new Float32Array(len), len, idx: 0, lp: 0, g: 0 };
    });
    this.dampK = 1 - Math.exp((-2 * Math.PI * damping) / sr);
    this.setT60(t60);
    this.v = new Float32Array(8);
  }

  setT60(t60) {
    for (const l of this.lines) l.g = Math.pow(10, (-3 * l.len) / (t60 * this.sr));
  }

  /** Process one stereo sample; writes wet result into out[0], out[1]. */
  process(inL, inR, out) {
    const v = this.v;
    const L = this.lines;
    // read + damp
    for (let i = 0; i < 8; i++) {
      const l = L[i];
      const s = l.buf[l.idx];
      l.lp += (s - l.lp) * this.dampK;
      v[i] = l.lp * l.g;
    }
    out[0] = (v[0] + v[2] + v[4] + v[6]) * 0.5;
    out[1] = (v[1] + v[3] + v[5] + v[7]) * 0.5;
    // fast Hadamard transform (8), normalised
    for (let h = 1; h < 8; h <<= 1) {
      for (let i = 0; i < 8; i += h << 1) {
        for (let j = i; j < i + h; j++) {
          const a = v[j], b = v[j + h];
          v[j] = a + b;
          v[j + h] = a - b;
        }
      }
    }
    const n = 0.35355339; // 1/sqrt(8)
    for (let i = 0; i < 8; i++) {
      const l = L[i];
      l.buf[l.idx] = v[i] * n + (i & 1 ? inR : inL) * 0.5;
      if (++l.idx >= l.len) l.idx = 0;
    }
    return out;
  }
}
