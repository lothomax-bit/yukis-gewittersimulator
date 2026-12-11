import { Layer, lerp, rand, ramp } from './layer.js';

/**
 * Verified Creative Commons 0 (Public Domain) recordings for all 4 drop surfaces
 * (sourced from Freesound CC0). Each surface is played through a seamless
 * dual-player crossfade engine with randomized offsets, subtle pitch variation,
 * and intensity-controlled low-pass filtering & gain.
 */
const SURFACE_CLIPS = {
  glass: new URL('../../../assets/audio/drops-glass.mp3', import.meta.url).href,
  metal: new URL('../../../assets/audio/drops-metal.mp3', import.meta.url).href,
  tarp: new URL('../../../assets/audio/drops-tarp.mp3', import.meta.url).href,
  puddle: new URL('../../../assets/audio/drops-puddle.mp3', import.meta.url).href,
};

/**
 * Hybrid DropsLayer:
 * - Primary engine: real CC0 recordings for every surface (glass, metal, tarp, puddle)
 *   crossfaded seamlessly with randomized offsets (zero MP3 loop seams, instant smooth
 *   crossfade when switching surfaces).
 * - Automatic fallback: procedural AudioWorklet (`js/dsp/drops.js`) if assets fail to load.
 */
export class DropsLayer extends Layer {
  constructor(ctx, destination) {
    super(ctx, destination);
    this.surface = 'glass';
  }

  start() {
    const { ctx } = this;

    // 1. Procedural AudioWorklet branch (automatic fallback only)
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

    // 2. Hybrid real-sample branch (all 4 surfaces)
    this.sampleHp = ctx.createBiquadFilter();
    this.sampleHp.type = 'highpass';
    this.sampleHp.frequency.value = 140;
    this.sampleHp.Q.value = 0.7;

    this.sampleLp = ctx.createBiquadFilter();
    this.sampleLp.type = 'lowpass';
    this.sampleLp.frequency.value = this._cutoff();
    this.sampleLp.Q.value = 0.7;

    this.sampleGain = ctx.createGain();
    this.sampleGain.gain.value = 0;

    this.sampleHp.connect(this.sampleLp);
    this.sampleLp.connect(this.sampleGain);
    this.sampleGain.connect(this.input);

    /** @type {Record<string, AudioBuffer>} */
    this.buffers = {};
    this.nextGrainAt = 0;
    /** @type {Set<{ src: AudioBufferSourceNode, env: GainNode, surface: string }>} */
    this.activeGrains = new Set();

    this._syncMode(0.05);
    this._loadAllClips();
  }

  async _loadAllClips() {
    // Load the currently selected surface first so playback switches over immediately
    const entries = Object.entries(SURFACE_CLIPS).sort(([a]) => (a === this.surface ? -1 : 1));
    await Promise.allSettled(
      entries.map(async ([surface, url]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        this.buffers[surface] = await this.ctx.decodeAudioData(ab);
        if (surface === this.surface) {
          this._syncMode(0.3);
        }
      }),
    );
  }

  _useSample() {
    return Boolean(this.buffers[this.surface]);
  }

  _cutoff() {
    return lerp(2600, 9800, this.intensity);
  }

  _targetGain() {
    return lerp(0.28, 0.96, this.intensity);
  }

  _syncMode(tc = 0.25) {
    if (!this.ctx || !this.workletGain) return;
    const useSample = this._useSample();
    ramp(this.ctx, this.workletGain.gain, useSample ? 0 : 1, tc);
    ramp(this.ctx, this.sampleGain.gain, useSample ? this._targetGain() : 0, tc);
    this.node?.port.postMessage({
      intensity: this.intensity,
      enabled: this.enabled && !useSample,
      surface: this.surface,
    });
    if (useSample && this.enabled) {
      const hasCurrent = [...this.activeGrains].some((g) => g.surface === this.surface);
      if (!hasCurrent) this.nextGrainAt = this.ctx.currentTime;
    }
  }

  /** Smoothly fade out any grains belonging to a previous surface. */
  _fadeOutOtherSurfaces(fadeSec = 0.45) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const g of this.activeGrains) {
      if (g.surface === this.surface) continue;
      g.env.gain.cancelScheduledValues(now);
      g.env.gain.setValueAtTime(g.env.gain.value, now);
      g.env.gain.linearRampToValueAtTime(0, now + fadeSec);
      try { g.src.stop(now + fadeSec + 0.05); } catch { /* already stopped */ }
    }
  }

  applyIntensity(tc = 0.3) {
    this.node?.port.postMessage({ intensity: this.intensity });
    if (this.ctx && this.sampleLp && this._useSample()) {
      ramp(this.ctx, this.sampleLp.frequency, this._cutoff(), tc);
      ramp(this.ctx, this.sampleGain.gain, this._targetGain(), tc);
    }
  }

  onEnabledChange(on) {
    this._syncMode(0.2);
    if (on && this._useSample()) {
      const hasCurrent = [...this.activeGrains].some((g) => g.surface === this.surface);
      if (!hasCurrent) this.nextGrainAt = this.ctx.currentTime;
    }
  }

  setSurface(surface) {
    const next = SURFACE_CLIPS[surface] ? surface : 'glass';
    if (next === this.surface) return;
    this.surface = next;
    this._fadeOutOtherSurfaces(0.45);
    this._syncMode(0.25);
    if (this.enabled && this._useSample()) {
      this.nextGrainAt = this.ctx.currentTime;
    }
  }

  /**
   * Schedule overlapping crossfaded segments from the active surface recording
   * so playback is completely seamless (zero MP3 padding clicks) and never loops audibly.
   */
  tick(now) {
    if (!this.enabled || !this._useSample()) return;
    if (now + 0.35 < this.nextGrainAt) return;

    const buf = this.buffers[this.surface];
    if (!buf) return;

    const rate = lerp(0.88, 1.08, this.intensity) * rand(0.96, 1.04);
    const hasCurrent = [...this.activeGrains].some((g) => g.surface === this.surface);
    const fadeIn = hasCurrent ? 2.2 : 0.45; // quick smooth entry on switch/start, long crossfade thereafter
    const fadeOut = 2.2;
    const playDur = 10.5;
    const neededBufSec = playDur * rate;
    const maxOffset = Math.max(0.1, buf.duration - neededBufSec - 0.25);
    const offset = rand(0.08, maxOffset);

    const startAt = Math.max(now + 0.03, this.nextGrainAt);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;

    const env = this.ctx.createGain();
    env.gain.setValueAtTime(0, startAt);
    env.gain.linearRampToValueAtTime(1, startAt + fadeIn);
    env.gain.setValueAtTime(1, startAt + playDur - fadeOut);
    env.gain.linearRampToValueAtTime(0, startAt + playDur);

    src.connect(env);
    env.connect(this.sampleHp);

    const grain = { src, env, surface: this.surface };
    this.activeGrains.add(grain);
    src.onended = () => {
      this.activeGrains.delete(grain);
      src.disconnect();
      env.disconnect();
    };
    src.start(startAt, offset, neededBufSec + 0.05);

    this.nextGrainAt = startAt + playDur - fadeOut;
  }

  stop() {
    for (const g of this.activeGrains) {
      try { g.src.stop(); } catch { /* already stopped */ }
      g.src.disconnect();
      g.env.disconnect();
    }
    this.activeGrains.clear();
    this.node?.disconnect();
    this.node = null;
    this.workletGain?.disconnect();
    this.sampleHp?.disconnect();
    this.sampleLp?.disconnect();
    this.sampleGain?.disconnect();
  }
}
