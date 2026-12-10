import { Layer, lerp, rand } from './layer.js';
import { biquad } from './rain.js';

/**
 * Thunder: event-based. Each strike is a one-shot brown-noise rumble with a
 * randomly "rolling" envelope and a falling lowpass, optionally preceded by a
 * sharp crack for close strikes. A synthetic reverb adds distance.
 *
 * Intensity → shorter gaps between strikes, closer (brighter, crack) strikes.
 */
export class ThunderLayer extends Layer {
  start() {
    const { ctx } = this;
    // Shared post-processing: low shelf for weight + reverb send
    this.bus = ctx.createGain();
    this.shelf = ctx.createBiquadFilter();
    this.shelf.type = 'lowshelf';
    this.shelf.frequency.value = 90;
    this.shelf.gain.value = 6;
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 4.5);
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.45;

    this.bus.connect(this.shelf).connect(this.input);
    this.bus.connect(this.reverb).connect(this.wet).connect(this.input);

    this.nextStrike = Infinity;
  }

  onEnabledChange(on) {
    // first strike soon after enabling, so the user hears what they turned on
    this.nextStrike = on ? this.ctx.currentTime + rand(2, 6) : Infinity;
  }

  /** Average seconds between strikes for the current intensity. */
  meanGap() {
    return lerp(75, 12, this.intensity);
  }

  applyIntensity() {
    if (!this.enabled || !this.bus) return;
    // if the storm got stronger, pull the next strike closer
    const maxNext = this.ctx.currentTime + this.meanGap() * 1.3;
    if (this.nextStrike > maxNext) this.nextStrike = this.ctx.currentTime + rand(2, this.meanGap());
  }

  tick(now) {
    if (!this.enabled || !this.bus) return;
    const lookahead = 1.5;
    if (now + lookahead >= this.nextStrike) {
      const at = Math.max(now + 0.05, this.nextStrike);
      this.strike(at);
      this.nextStrike = at + this.meanGap() * rand(0.45, 1.55);
    }
  }

  strike(t) {
    const { ctx, noise } = this;
    const i = this.intensity;
    // closeness 0 = far away grumble, 1 = right overhead
    const closeness = Math.min(1, Math.random() ** lerp(2.2, 0.8, i) * lerp(0.6, 1, i));
    const duration = Math.min(
      noise.brown.duration - 0.5,
      rand(5, 9) + (1 - closeness) * rand(1, 4),
    );

    const pan = ctx.createStereoPanner();
    pan.pan.value = rand(-0.6, 0.6);
    pan.connect(this.bus);

    // --- Rumble ---
    const src = ctx.createBufferSource();
    src.buffer = noise.brown;
    const lp = biquad(ctx, 'lowpass', 300, 0.7);
    const env = ctx.createGain();
    env.gain.value = 0;
    src.connect(lp).connect(env).connect(pan);

    const startCutoff = lerp(250, 1400, closeness);
    lp.frequency.setValueAtTime(startCutoff, t);
    lp.frequency.exponentialRampToValueAtTime(lerp(70, 140, closeness), t + duration);

    const peak = lerp(0.9, 2.6, closeness);
    env.gain.setValueCurveAtTime(rumbleEnvelope(duration, closeness, peak), t, duration);

    src.start(t, rand(0, noise.brown.duration - duration - 0.1));
    src.stop(t + duration + 0.05);
    src.onended = () => { src.disconnect(); pan.disconnect(); };

    // --- Crack (close strikes only) ---
    if (closeness > 0.55) {
      const crack = ctx.createBufferSource();
      crack.buffer = noise.white;
      const bp = biquad(ctx, 'bandpass', rand(1200, 2500), 0.5);
      const cEnv = ctx.createGain();
      const amp = lerp(0.2, 0.9, (closeness - 0.55) / 0.45);
      cEnv.gain.setValueAtTime(0, t);
      cEnv.gain.linearRampToValueAtTime(amp, t + 0.012);
      cEnv.gain.setTargetAtTime(amp * 0.35, t + 0.03, 0.05);
      cEnv.gain.setTargetAtTime(0, t + 0.15, 0.25);
      crack.connect(bp).connect(cEnv).connect(pan);
      crack.start(t, rand(0, 5));
      crack.stop(t + 1.6);
      crack.onended = () => crack.disconnect();
    }
  }
}

/**
 * Builds an amplitude curve with several random "rolls" under an overall
 * exponential decay – the characteristic rolling of thunder.
 */
export function rumbleEnvelope(duration, closeness, peak, points = 256) {
  const curve = new Float32Array(points);
  const rolls = 2 + Math.floor(Math.random() * 4);
  const attack = lerp(0.6, 0.04, closeness); // seconds
  const decay = duration / lerp(3.2, 4.5, closeness);
  const bumps = Array.from({ length: rolls }, (_, k) => ({
    at: k === 0 ? attack : rand(attack, duration * 0.6),
    amp: k === 0 ? 1 : rand(0.35, 0.85),
    width: rand(0.25, 1.1),
  }));
  for (let n = 0; n < points; n++) {
    const tt = (n / (points - 1)) * duration;
    let v = 0;
    for (const b of bumps) {
      const d = tt - b.at;
      // fast rise, slower fall around each bump
      v += b.amp * (d < 0 ? Math.exp(-((d / (b.width * 0.35)) ** 2)) : Math.exp(-d / b.width));
    }
    const fadeIn = Math.min(1, tt / attack);
    const fadeOut = Math.min(1, (duration - tt) / 0.4);
    curve[n] = peak * Math.min(1.4, v) * Math.exp(-tt / decay) * fadeIn * fadeOut;
  }
  curve[0] = 0;
  curve[points - 1] = 0;
  return curve;
}

/** Synthetic stereo impulse response: decaying, darkening noise. */
function makeImpulse(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      lp += (Math.random() * 2 - 1 - lp) * lerp(0.6, 0.05, t); // darker towards the tail
      d[i] = lp * (1 - t) ** 2.5;
    }
  }
  return ir;
}
