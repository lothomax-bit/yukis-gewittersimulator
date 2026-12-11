import { Layer, lerp, rand, ramp } from './layer.js';

/**
 * Verified Public Domain puddle/gutter water-drop recordings (pdsounds.org via Wikimedia Commons).
 * Crossfaded continuously with randomized start offsets and pitch variation so there are
 * never loop seams or repetitive patterns, even across hours of playback.
 */
const PUDDLE_CLIPS = [
  new URL('../../../assets/audio/puddle-1.mp3', import.meta.url).href,
  new URL('../../../assets/audio/puddle-2.mp3', import.meta.url).href,
];

/**
 * Hybrid DropsLayer:
 * - For `puddle`: plays real Public Domain puddle/gutter water recordings via a
 *   dual-player equal-power crossfade engine with intensity-driven low-pass filtering,
 *   playback rate scaling, and randomized offsets (immune to MP3 loop-padding seams).
 * - For `glass`, `metal`, `tarp` (and fallback if MP3s fail to load): uses the
 *   procedural AudioWorklet (`js/dsp/drops.js`).
 */
export class DropsLayer extends Layer {
  constructor(ctx, destination) {
    super(ctx, destination);
    this.surface = 'puddle';
  }

  start() {
    const { ctx } = this;

    // 1. Procedural AudioWorklet branch (glass, metal, tarp, + fallback)
    this.workletGain = ctx.createGain();
    this.workletGain.gain.value = 0;
    this.node = new AudioWorkletNode(ctx, 'storm-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { type: 'drops', seed: Math.floor(Math.random() * 2 ** 31) },
    });
    this.node.connect(this.workletGain);
    this.workletGain.connect(this.input);

    // 2. Hybrid real-sample branch (puddle)
    this.puddleHp = ctx.createBiquadFilter();
    this.puddleHp.type = 'highpass';
    this.puddleHp.frequency.value = 220;
    this.puddleHp.Q.value = 0.7;

    this.puddleLp = ctx.createBiquadFilter();
    this.puddleLp.type = 'lowpass';
    this.puddleLp.frequency.value = this._puddleCutoff();
    this.puddleLp.Q.value = 0.7;

    this.puddleGain = ctx.createGain();
    this.puddleGain.gain.value = 0;

    this.puddleHp.connect(this.puddleLp);
    this.puddleLp.connect(this.puddleGain);
    this.puddleGain.connect(this.input);

    /** @type {AudioBuffer[]} */
    this.puddleBuffers = [];
    this.lastBufIdx = -1;
    this.nextGrainAt = 0;
    /** @type {Set<AudioBufferSourceNode>} */
    this.activeSources = new Set();

    this._syncMode(0.05);
    this._loadPuddleClips();
  }

  async _loadPuddleClips() {
    const results = await Promise.allSettled(
      PUDDLE_CLIPS.map(async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        return this.ctx.decodeAudioData(ab);
      }),
    );
    this.puddleBuffers = results
      .filter((r) => r.status === 'fulfilled')
      .map((r) => r.value);
    if (this.puddleBuffers.length > 0) {
      this._syncMode(0.35);
    }
  }

  _useSample() {
    return this.surface === 'puddle' && this.puddleBuffers.length > 0;
  }

  _puddleCutoff() {
    return lerp(2600, 8800, this.intensity);
  }

  _puddleTargetGain() {
    // Matches the perceived loudness of glass/metal/tarp across the intensity slider
    return lerp(0.30, 0.98, this.intensity);
  }

  _syncMode(tc = 0.25) {
    if (!this.ctx || !this.workletGain) return;
    const useSample = this._useSample();
    ramp(this.ctx, this.workletGain.gain, useSample ? 0 : 1, tc);
    ramp(this.ctx, this.puddleGain.gain, useSample ? this._puddleTargetGain() : 0, tc);
    this.node?.port.postMessage({
      intensity: this.intensity,
      enabled: this.enabled && !useSample,
      surface: this.surface,
    });
    if (useSample && this.enabled && this.activeSources.size === 0) {
      this.nextGrainAt = this.ctx.currentTime;
    }
  }

  applyIntensity(tc = 0.3) {
    this.node?.port.postMessage({ intensity: this.intensity });
    if (this.ctx && this.puddleLp && this._useSample()) {
      ramp(this.ctx, this.puddleLp.frequency, this._puddleCutoff(), tc);
      ramp(this.ctx, this.puddleGain.gain, this._puddleTargetGain(), tc);
    }
  }

  onEnabledChange(on) {
    this._syncMode(0.2);
    if (on && this._useSample() && this.activeSources.size === 0) {
      this.nextGrainAt = this.ctx.currentTime;
    }
  }

  setSurface(surface) {
    this.surface = surface || 'puddle';
    this._syncMode(0.2);
  }

  /**
   * Schedule overlapping crossfaded puddle segments so playback is completely
   * seamless (zero MP3 padding clicks) and never sounds loopy.
   */
  tick(now) {
    if (!this.enabled || !this._useSample()) return;
    if (now + 0.35 < this.nextGrainAt) return;

    const n = this.puddleBuffers.length;
    let idx = Math.floor(Math.random() * n);
    if (n > 1 && idx === this.lastBufIdx) idx = (idx + 1) % n;
    this.lastBufIdx = idx;
    const buf = this.puddleBuffers[idx];

    const rate = lerp(0.84, 1.12, this.intensity) * rand(0.95, 1.05);
    const fade = 2.2;
    const playDur = 9.5; // real-time seconds
    const neededBufSec = playDur * rate;
    const maxOffset = Math.max(0.1, buf.duration - neededBufSec - 0.2);
    const offset = rand(0.08, maxOffset);

    const startAt = Math.max(now + 0.04, this.nextGrainAt);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, startAt);
    env.gain.linearRampToValueAtTime(1, startAt + fade);
    env.gain.setValueAtTime(1, startAt + playDur - fade);
    env.gain.linearRampToValueAtTime(0, startAt + playDur);

    src.connect(env);
    env.connect(this.puddleHp);

    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
      src.disconnect();
      env.disconnect();
    };
    src.start(startAt, offset, neededBufSec + 0.05);

    // Start the next overlapping segment right as this one begins fading out
    this.nextGrainAt = startAt + playDur - fade;
  }

  stop() {
    for (const s of this.activeSources) {
      try { s.stop(); } catch { /* already stopped */ }
      s.disconnect();
    }
    this.activeSources.clear();
    this.node?.disconnect();
    this.node = null;
    this.workletGain?.disconnect();
    this.puddleHp?.disconnect();
    this.puddleLp?.disconnect();
    this.puddleGain?.disconnect();
  }
}
