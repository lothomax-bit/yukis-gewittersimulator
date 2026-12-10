/**
 * Base class for a sound layer.
 *
 * Signal chain:  [internal nodes] → input → enableGain → volumeGain → destination
 *
 * - enableGain fades between 0 and 1 when the layer is toggled (no clicks).
 * - volumeGain follows the user's volume slider (perceptual curve v²).
 * - intensity changes the character of the sound and is interpreted by subclasses.
 */
export class Layer {
  /**
   * @param {AudioContext} ctx
   * @param {{white: AudioBuffer, pink: AudioBuffer, brown: AudioBuffer}} noise
   * @param {AudioNode} destination
   */
  constructor(ctx, noise, destination) {
    this.ctx = ctx;
    this.noise = noise;
    this.enabled = false;
    this.volume = 0.5;
    this.intensity = 0.5;

    this.input = ctx.createGain();
    this.enableGain = ctx.createGain();
    this.enableGain.gain.value = 0;
    this.volumeGain = ctx.createGain();
    this.volumeGain.gain.value = this.volume ** 2;

    this.input.connect(this.enableGain).connect(this.volumeGain).connect(destination);
    /** @type {AudioScheduledSourceNode[]} */
    this.sources = [];
  }

  setEnabled(on, fade = 1.5) {
    if (on === this.enabled) return;
    this.enabled = on;
    const g = this.enableGain.gain;
    const now = this.ctx.currentTime;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(on ? 1 : 0, now + fade);
    this.onEnabledChange(on);
  }

  setVolume(v) {
    this.volume = clamp01(v);
    ramp(this.ctx, this.volumeGain.gain, this.volume ** 2, 0.15);
  }

  setIntensity(v) {
    this.intensity = clamp01(v);
    this.applyIntensity(0.4);
  }

  /** Build long-running nodes. Override in subclasses. */
  start() {}

  /** Called ~10×/s with the current context time. Override for modulation/scheduling. */
  // eslint-disable-next-line no-unused-vars
  tick(now) {}

  /** Override: map this.intensity to node parameters. */
  // eslint-disable-next-line no-unused-vars
  applyIntensity(timeConstant) {}

  // eslint-disable-next-line no-unused-vars
  onEnabledChange(on) {}

  stop() {
    for (const s of this.sources) {
      try { s.stop(); } catch { /* already stopped */ }
      s.disconnect();
    }
    this.sources = [];
  }
}

export const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));
export const lerp = (a, b, t) => a + (b - a) * t;
export const rand = (a, b) => a + Math.random() * (b - a);

/** Smoothly move an AudioParam towards a value. */
export function ramp(ctx, param, value, timeConstant = 0.3, at = ctx.currentTime) {
  param.cancelScheduledValues(at);
  param.setTargetAtTime(value, at, timeConstant);
}
