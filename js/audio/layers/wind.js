import { Layer, lerp, rand, ramp } from './layer.js';
import { loopSource } from '../noise.js';
import { biquad } from './rain.js';

/**
 * Wind: two independent resonant noise bands (left/right) whose centre
 * frequency and level follow a smoothed random walk – this produces gusts.
 * Intensity increases gust depth, gust frequency and resonance (howl).
 */
export class WindLayer extends Layer {
  start() {
    const { ctx, noise } = this;
    this.bands = [-0.55, 0.55].map((pan, idx) => {
      const src = loopSource(ctx, idx ? noise.pink : noise.brown);
      const bp = biquad(ctx, 'bandpass', 400, 1.5);
      const lp = biquad(ctx, 'lowpass', 2500, 0.3);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(bp).connect(lp).connect(gain).connect(panner).connect(this.input);
      this.sources.push(src);
      return { bp, gain, gust: 0.3, target: 0.3, nextChange: 0, makeup: idx ? 1.6 : 3.2 };
    });
  }

  tick(now) {
    if (!this.bands) return;
    const i = this.intensity;
    for (const b of this.bands) {
      if (now >= b.nextChange) {
        // stronger wind → more frequent, more extreme gusts
        b.target = Math.random() ** lerp(1.6, 0.7, i);
        b.nextChange = now + rand(lerp(6, 2, i), lerp(14, 6, i));
      }
      b.gust += (b.target - b.gust) * lerp(0.015, 0.04, i);

      const g = b.gust;
      const freq = lerp(180, 320, i) + g * lerp(250, 900, i);
      const level = (lerp(0.25, 0.45, i) + g * lerp(0.25, 0.75, i)) * b.makeup;
      ramp(this.ctx, b.bp.frequency, freq, 0.6);
      ramp(this.ctx, b.bp.Q, lerp(1.2, 4, i) * (0.7 + g * 0.6), 0.6);
      ramp(this.ctx, b.gain.gain, level, 0.6);
    }
  }
}
