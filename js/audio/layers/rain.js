import { Layer, lerp, rand, ramp } from './layer.js';
import { loopSource } from '../noise.js';

/**
 * Rain: three noise bands
 *  - body:   pink noise, band-limited – the steady "shhh" of rain
 *  - patter: white noise around 3–7 kHz – the bright hiss of heavy rain
 *  - low:    brown noise, lowpassed – distant rain / water rushing
 * Intensity opens the filters and brings in patter; a slow random walk
 * makes the rain swell and ebb naturally.
 */
export class RainLayer extends Layer {
  start() {
    const { ctx, noise } = this;

    // Body
    this.bodySrc = loopSource(ctx, noise.pink);
    this.bodyHP = biquad(ctx, 'highpass', 350, 0.5);
    this.bodyLP = biquad(ctx, 'lowpass', 4000, 0.4);
    this.bodyGain = ctx.createGain();
    this.bodySrc.connect(this.bodyHP).connect(this.bodyLP).connect(this.bodyGain).connect(this.input);

    // Patter
    this.patterSrc = loopSource(ctx, noise.white);
    this.patterBP = biquad(ctx, 'bandpass', 5000, 0.6);
    this.patterGain = ctx.createGain();
    this.patterSrc.connect(this.patterBP).connect(this.patterGain).connect(this.input);

    // Low rush
    this.lowSrc = loopSource(ctx, noise.brown);
    this.lowLP = biquad(ctx, 'lowpass', 500, 0.5);
    this.lowGain = ctx.createGain();
    this.lowSrc.connect(this.lowLP).connect(this.lowGain).connect(this.input);

    this.sources.push(this.bodySrc, this.patterSrc, this.lowSrc);

    this.swell = 0.5;
    this.swellTarget = 0.5;
    this.nextSwellChange = 0;
    this.applyIntensity(0.01);
  }

  applyIntensity(tc) {
    if (!this.bodyGain) return;
    const i = this.intensity;
    const s = lerp(0.85, 1.15, this.swell); // natural fluctuation
    const ctx = this.ctx;
    ramp(ctx, this.bodyLP.frequency, lerp(1800, 9000, i) * s, tc);
    ramp(ctx, this.bodyHP.frequency, lerp(500, 250, i), tc);
    ramp(ctx, this.bodyGain.gain, lerp(0.55, 0.9, i) * s, tc);
    ramp(ctx, this.patterGain.gain, lerp(0.0, 0.22, i * i) * s, tc);
    ramp(ctx, this.patterBP.frequency, lerp(3500, 6500, i), tc);
    ramp(ctx, this.lowGain.gain, lerp(0.25, 0.7, i), tc);
  }

  tick(now) {
    if (!this.bodyGain) return;
    if (now >= this.nextSwellChange) {
      this.swellTarget = Math.random();
      this.nextSwellChange = now + rand(4, 12);
    }
    this.swell += (this.swellTarget - this.swell) * 0.02;
    this.applyIntensity(1.5);
  }
}

export function biquad(ctx, type, frequency, Q = 1) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = frequency;
  f.Q.value = Q;
  return f;
}
