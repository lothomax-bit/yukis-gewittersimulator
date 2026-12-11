import { Layer, lerp, rand } from './layer.js';

/**
 * Verified Public Domain thunder recordings (pdsounds.org via Wikimedia Commons),
 * ordered from close overhead cracks (near ≈ 0.9) to distant rolling rumbles (near ≈ 0.2).
 * Each strike is procedurally varied in pitch, atmospheric low-pass filtering,
 * stereo placement, gain, and optional layered secondary rumble.
 */
const THUNDER_CLIPS = [
  { url: new URL('../../../assets/audio/thunder-1.mp3', import.meta.url).href, near: 0.92 },
  { url: new URL('../../../assets/audio/thunder-2.mp3', import.meta.url).href, near: 0.78 },
  { url: new URL('../../../assets/audio/thunder-3.mp3', import.meta.url).href, near: 0.62 },
  { url: new URL('../../../assets/audio/thunder-4.mp3', import.meta.url).href, near: 0.44 },
  { url: new URL('../../../assets/audio/thunder-5.mp3', import.meta.url).href, near: 0.22 },
];

/**
 * Hybrid thunder layer:
 * - Primary engine: real Public Domain thunder recordings procedurally varied
 *   in playbackRate, distance-dependent atmospheric low-pass filtering,
 *   low-shelf sub-bass warmth, stereo panning, and optional layered echoes.
 * - Automatic fallback: procedural Web Worker synthesis (js/dsp/thunder.js) if
 *   audio assets fail to fetch or decode.
 *
 * Intensity → shorter gaps between strikes and closer strikes on average.
 */
export class ThunderLayer extends Layer {
  start() {
    /** @type {{ buffer: AudioBuffer, near: number }[]} */
    this.clips = [];
    this.clipsLoading = false;
    this.clipsFailed = false;
    this.lastClip = null;
    /** @type {Set<AudioBufferSourceNode>} */
    this.activeSources = new Set();

    // Fallback procedural worker state (only used if MP3 assets fail to load)
    this.ready = null;
    this.rendering = false;
    this.reqId = 0;
    this.worker = null;

    this.nextStrike = Infinity;
    this._loadClips();
  }

  async _loadClips() {
    if (this.clipsLoading) return;
    this.clipsLoading = true;
    const results = await Promise.allSettled(
      THUNDER_CLIPS.map(async (item) => {
        const res = await fetch(item.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ab = await res.arrayBuffer();
        const buffer = await this.ctx.decodeAudioData(ab);
        return { buffer, near: item.near };
      }),
    );
    this.clips = results
      .filter((r) => r.status === 'fulfilled')
      .map((r) => r.value);
    this.clipsLoading = false;
    if (this.clips.length === 0) {
      this.clipsFailed = true;
      this._initFallbackWorker();
    }
  }

  _initFallbackWorker() {
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL('../thunder-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => this._onRendered(e.data);
      this.worker.onerror = () => {
        this.worker?.terminate();
        this.worker = null;
        this.rendering = false;
        this._prepareFallback();
      };
    } catch {
      this.worker = null;
    }
    this._prepareFallback();
  }

  /** 0 = far-away grumble, 1 = right overhead. */
  _closeness() {
    const i = this.intensity;
    return Math.min(1, Math.random() ** lerp(2.2, 0.8, i) * lerp(0.6, 1, i));
  }

  _prepareFallback() {
    if (this.rendering || this.ready) return;
    this.rendering = true;
    const msg = {
      id: ++this.reqId,
      sampleRate: this.ctx.sampleRate,
      closeness: this._closeness(),
      intensity: this.intensity,
    };
    if (this.worker) {
      this.worker.postMessage(msg);
    } else {
      setTimeout(async () => {
        const { renderThunder } = await import('../../dsp/thunder.js');
        const r = renderThunder(msg.sampleRate, msg);
        this._onRendered({ id: msg.id, left: r.left, right: r.right });
      }, 0);
    }
  }

  _onRendered({ id, left, right }) {
    if (id !== this.reqId) return;
    this.rendering = false;
    const buf = this.ctx.createBuffer(2, left.length, this.ctx.sampleRate);
    buf.copyToChannel(left, 0);
    buf.copyToChannel(right, 1);
    this.ready = buf;
  }

  /** Pick a clip matching `closeness` without repeating the previous strike. */
  _pickClip(closeness) {
    const pool = this.clips.length > 1
      ? this.clips.filter((c) => c !== this.lastClip)
      : this.clips;
    // Softmax-like weighting favoring clips whose recorded character fits closeness
    const weights = pool.map((c) => Math.exp(-Math.abs(c.near - closeness) * 3.2));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  /** Schedule one procedurally varied real thunder recording. */
  _playClip(clip, at, closeness, gainScale = 1, panOverride = null) {
    const { ctx } = this;
    const src = ctx.createBufferSource();
    src.buffer = clip.buffer;

    // Subtle pitch/speed shift: distant strikes deeper & slower, near strikes snappier
    src.playbackRate.value = lerp(0.85, 1.05, closeness) * rand(0.94, 1.06);

    // Atmospheric absorption: high frequencies attenuate strongly with distance
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380 * (18 ** closeness); // ~380 Hz (far) → ~6840 Hz (overhead)
    lp.Q.value = 0.7;

    // Subtle low-shelf warmth for deep rolling chest rumble
    const shelf = ctx.createBiquadFilter();
    shelf.type = 'lowshelf';
    shelf.frequency.value = 95;
    shelf.gain.value = lerp(3.5, 2.0, closeness);

    // Stereo placement: distant strikes span wider across the sky
    const panVal = panOverride ?? (rand(-0.65, 0.65) * lerp(0.9, 0.35, closeness));
    const gain = ctx.createGain();
    gain.gain.value = lerp(0.45, 1.05, closeness) * gainScale;

    let tail = shelf;
    let panner = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, panVal));
      shelf.connect(panner);
      tail = panner;
    }

    src.connect(lp);
    lp.connect(shelf);
    tail.connect(gain);
    gain.connect(this.input);

    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
      src.disconnect();
      lp.disconnect();
      shelf.disconnect();
      panner?.disconnect();
      gain.disconnect();
    };
    src.start(at);
    return panVal;
  }

  onEnabledChange(on) {
    // first strike soon after enabling, so the user hears what they turned on
    this.nextStrike = on ? this.ctx.currentTime + rand(1.8, 4.5) : Infinity;
    if (on && this.clipsFailed) this._prepareFallback();
  }

  /** Average seconds between strikes for the current intensity. */
  meanGap() {
    return lerp(65, 11, this.intensity);
  }

  applyIntensity() {
    if (!this.enabled || !this.ctx) return;
    // if the storm got stronger, pull the next strike closer
    const maxNext = this.ctx.currentTime + this.meanGap() * 1.3;
    if (this.nextStrike > maxNext) this.nextStrike = this.ctx.currentTime + rand(2, this.meanGap());
  }

  tick(now) {
    if (!this.enabled) return;
    if (now + 1.2 < this.nextStrike) return;

    if (this.clips.length > 0) {
      const at = Math.max(now + 0.05, this.nextStrike);
      const closeness = this._closeness();
      const clip = this._pickClip(closeness);
      this.lastClip = clip;
      const pan = this._playClip(clip, at, closeness);

      // At higher intensities, occasionally layer a softer distant rolling echo across the sky
      if (this.intensity > 0.55 && Math.random() < lerp(0.15, 0.42, this.intensity) && this.clips.length > 1) {
        const echoClip = this._pickClip(Math.max(0.1, closeness * 0.4));
        if (echoClip !== clip) {
          this._playClip(echoClip, at + rand(1.4, 3.2), Math.max(0.08, closeness * 0.35), 0.42, -pan * 0.7);
        }
      }

      this.nextStrike = at + this.meanGap() * rand(0.45, 1.55);
      return;
    }

    // Still loading MP3s? Wait briefly before falling back
    if (this.clipsLoading) return;

    // Fallback to procedural synthesis if MP3s failed
    if (!this.ready) { this._prepareFallback(); return; }
    const at = Math.max(now + 0.05, this.nextStrike);
    const src = this.ctx.createBufferSource();
    src.buffer = this.ready;
    src.connect(this.input);
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
      src.disconnect();
    };
    src.start(at);
    this.ready = null;
    this._prepareFallback();
    this.nextStrike = at + this.meanGap() * rand(0.45, 1.55);
  }

  stop() {
    for (const s of this.activeSources) {
      try { s.stop(); } catch { /* already stopped */ }
      s.disconnect();
    }
    this.activeSources.clear();
    this.worker?.terminate();
    this.worker = null;
  }
}
