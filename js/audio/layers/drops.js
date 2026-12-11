import { Layer, lerp, rand, ramp } from './layer.js';

/**
 * Isolated single-drop audio sprites (8 denoised, zero-background real CC0 drop
 * impacts per surface, packed in 0.25 s slots with pure digital silence between slots).
 * Total size across all 4 surfaces: ~100 KB.
 */
const SURFACE_SPRITES = {
  glass: new URL('../../../assets/audio/drops-glass.mp3', import.meta.url).href,
  metal: new URL('../../../assets/audio/drops-metal.mp3', import.meta.url).href,
  tarp: new URL('../../../assets/audio/drops-tarp.mp3', import.meta.url).href,
  puddle: new URL('../../../assets/audio/drops-puddle.mp3', import.meta.url).href,
};

const N_SLOTS = 8;
const SLOT_SEC = 0.25;
const SLOT_OFFSET = 0.015;
const SLOT_PLAY_DUR = 0.21;

/**
 * Hybrid DropsLayer (One-Shot Poisson Sample Engine):
 * - Primary engine: triggers isolated real CC0 single-drop impacts on pure digital
 *   silence (zero background noise, zero hiss, zero room tone) using a sample-accurate
 *   Web Audio lookahead Poisson scheduler.
 * - Intensity controls the real drop rate (~1.2 to ~16 drops/s) and subtle brightness.
 * - Each drop is randomly varied in slot, playbackRate (size), stereo pan, and distance gain.
 * - Automatic fallback: procedural AudioWorklet (`js/dsp/drops.js`) if sprites fail to load.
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

    // 2. Shared output filter & gain for one-shot real drops
    this.sampleLp = ctx.createBiquadFilter();
    this.sampleLp.type = 'lowpass';
    this.sampleLp.frequency.value = this._cutoff();
    this.sampleLp.Q.value = 0.65;

    this.sampleGain = ctx.createGain();
    this.sampleGain.gain.value = 0;

    this.sampleLp.connect(this.sampleGain);
    this.sampleGain.connect(this.input);

    /** @type {Record<string, AudioBuffer>} */
    this.buffers = {};
    this.lastSlot = -1;
    this.nextDropAt = 0;
    /** @type {Set<AudioBufferSourceNode>} */
    this.activeSources = new Set();

    this._syncMode(0.05);
    this._loadAllSprites();
  }

  async _loadAllSprites() {
    const entries = Object.entries(SURFACE_SPRITES).sort(([a]) => (a === this.surface ? -1 : 1));
    await Promise.allSettled(
      entries.map(async ([surface, url]) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        this.buffers[surface] = await this.ctx.decodeAudioData(ab);
        if (surface === this.surface) {
          this._syncMode(0.2);
        }
      }),
    );
  }

  _useSample() {
    return Boolean(this.buffers[this.surface]);
  }

  /** Drops per second controlled directly by the intensity slider. */
  _dropRate() {
    const mul = { glass: 1.0, metal: 0.9, puddle: 0.85, tarp: 1.15 }[this.surface] ?? 1.0;
    return lerp(1.2, 15.5, this.intensity ** 1.35) * mul;
  }

  _cutoff() {
    return lerp(5500, 11500, this.intensity);
  }

  _targetGain() {
    // Balanced headroom across all 4 surfaces
    const surfGain = { glass: 0.78, metal: 0.68, puddle: 0.82, tarp: 0.78 }[this.surface] ?? 0.78;
    return surfGain * lerp(0.75, 1.05, this.intensity);
  }

  _syncMode(tc = 0.15) {
    if (!this.ctx || !this.workletGain) return;
    const useSample = this._useSample();
    ramp(this.ctx, this.workletGain.gain, useSample ? 0 : 1, tc);
    ramp(this.ctx, this.sampleGain.gain, useSample ? this._targetGain() : 0, tc);
    this.node?.port.postMessage({
      intensity: this.intensity,
      enabled: this.enabled && !useSample,
      surface: this.surface,
    });
    if (useSample && this.enabled && this.nextDropAt < this.ctx.currentTime) {
      this.nextDropAt = this.ctx.currentTime + rand(0.02, 0.15);
    }
  }

  applyIntensity(tc = 0.25) {
    this.node?.port.postMessage({ intensity: this.intensity });
    if (this.ctx && this.sampleLp && this._useSample()) {
      ramp(this.ctx, this.sampleLp.frequency, this._cutoff(), tc);
      ramp(this.ctx, this.sampleGain.gain, this._targetGain(), tc);
      // If rate increased sharply, pull the next drop closer
      const maxWait = 1.5 / this._dropRate();
      if (this.nextDropAt > this.ctx.currentTime + maxWait) {
        this.nextDropAt = this.ctx.currentTime + rand(0.03, maxWait);
      }
    }
  }

  onEnabledChange(on) {
    this._syncMode(0.15);
    if (on && this._useSample()) {
      this.nextDropAt = this.ctx.currentTime + rand(0.04, 0.2);
    }
  }

  setSurface(surface) {
    const next = SURFACE_SPRITES[surface] ? surface : 'glass';
    if (next === this.surface) return;
    this.surface = next;
    this.lastSlot = -1;
    this._syncMode(0.15);
    if (this.enabled && this._useSample()) {
      this.nextDropAt = this.ctx.currentTime + rand(0.03, 0.12);
    }
  }

  _scheduleDrop(buf, at) {
    const { ctx } = this;
    // Pick a random slot without repeating the exact same drop twice in a row
    let slot = Math.floor(Math.random() * N_SLOTS);
    if (slot === this.lastSlot) slot = (slot + 1 + Math.floor(Math.random() * (N_SLOTS - 1))) % N_SLOTS;
    this.lastSlot = slot;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    // Size variation: small drops slightly higher, large drops slightly deeper
    src.playbackRate.value = rand(0.82, 1.22);

    const dist = Math.random(); // 0 = near, 1 = far
    const gain = ctx.createGain();
    gain.gain.value = lerp(0.9, 0.26, dist ** 0.8) * rand(0.85, 1.0);

    let panner = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = rand(-0.85, 0.85);
      src.connect(panner);
      panner.connect(gain);
    } else {
      src.connect(gain);
    }
    gain.connect(this.sampleLp);

    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
      src.disconnect();
      panner?.disconnect();
      gain.disconnect();
    };
    const offset = slot * SLOT_SEC + SLOT_OFFSET;
    const dur = Math.min(SLOT_PLAY_DUR, Math.max(0.05, buf.duration - offset));
    src.start(at, offset, dur);
  }

  /**
   * Lookahead Poisson scheduler (called ~10×/s): schedules all drops falling inside
   * the next 160 ms window on the sample-accurate audio clock.
   */
  tick(now) {
    if (!this.enabled || !this._useSample()) return;
    const buf = this.buffers[this.surface];
    if (!buf) return;

    const horizon = now + 0.16;
    if (this.nextDropAt < now - 0.1) this.nextDropAt = now + 0.02;

    const rate = this._dropRate();
    let safety = 0;
    while (this.nextDropAt <= horizon && safety++ < 12) {
      this._scheduleDrop(buf, Math.max(now + 0.005, this.nextDropAt));
      const dt = -Math.log(Math.max(1e-5, Math.random())) / rate;
      this.nextDropAt += Math.max(0.018, dt);
    }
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
    this.sampleLp?.disconnect();
    this.sampleGain?.disconnect();
  }
}
