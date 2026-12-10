import { Layer, lerp, rand } from './layer.js';
import { biquad } from './rain.js';

/**
 * Drops on roof / window: individual droplets scheduled as a Poisson process
 * with a lookahead scheduler on the audio clock.
 *  - "plink": tiny sine ping with falling pitch (drop on glass / puddle)
 *  - "tock":  short band-passed noise click (drop on roof / sill)
 * Intensity → more drops per second and more heavy "tocks".
 */
export class DropsLayer extends Layer {
  start() {
    const { ctx } = this;
    // gentle low-pass so drops sound like they're outside the window
    this.tone = biquad(ctx, 'lowpass', 6000, 0.5);
    this.tone.connect(this.input);
    this.cursor = ctx.currentTime;
  }

  onEnabledChange(on) {
    if (on) this.cursor = this.ctx.currentTime + 0.1;
  }

  rate() {
    return lerp(2, 38, this.intensity ** 1.4); // drops per second
  }

  tick(now) {
    if (!this.enabled || !this.tone) return;
    const horizon = now + 1.5;
    if (this.cursor < now) this.cursor = now + 0.02; // after suspend / throttling
    // hard cap per tick protects against pathological catch-up
    let budget = 120;
    while (this.cursor < horizon && budget-- > 0) {
      this.cursor += -Math.log(1 - Math.random()) / this.rate();
      this.drop(this.cursor);
    }
  }

  drop(t) {
    const heavy = Math.random() < lerp(0.25, 0.6, this.intensity);
    const level = rand(0.15, 1) ** 2;
    const pan = this.ctx.createStereoPanner();
    pan.pan.value = rand(-0.85, 0.85);
    pan.connect(this.tone);
    const node = heavy ? this.tock(t, level, pan) : this.plink(t, level, pan);
    node.onended = () => { node.disconnect(); pan.disconnect(); };
  }

  plink(t, level, out) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f = rand(1400, 4200);
    osc.frequency.setValueAtTime(f, t);
    osc.frequency.exponentialRampToValueAtTime(f * rand(0.45, 0.7), t + 0.06);
    const env = ctx.createGain();
    const dur = rand(0.03, 0.08);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level * 0.22, t + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
    return osc;
  }

  tock(t, level, out) {
    const { ctx, noise } = this;
    const src = ctx.createBufferSource();
    src.buffer = noise.white;
    const bp = biquad(ctx, 'bandpass', rand(700, 2600), rand(3, 7));
    const env = ctx.createGain();
    const dur = rand(0.025, 0.06);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(level * 1.6, t + 0.001);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp).connect(env).connect(out);
    src.start(t, rand(0, noise.white.duration - 0.2));
    src.stop(t + dur + 0.02);
    return src;
  }
}
