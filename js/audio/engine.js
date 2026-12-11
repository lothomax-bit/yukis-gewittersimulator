import { WorkletLayer } from './layers/worklet-layer.js';
import { ThunderLayer } from './layers/thunder.js';
import { DropsLayer } from './layers/drops.js';

/** Generators are mixed with headroom; this brings the result to a useful level. */
const MAKEUP_GAIN = 2.5;

const LAYER_FACTORIES = {
  thunder: (ctx, dest) => new ThunderLayer(ctx, dest),
  rain: (ctx, dest) => new WorkletLayer(ctx, dest, 'rain'),
  wind: (ctx, dest) => new WorkletLayer(ctx, dest, 'wind'),
  drops: (ctx, dest) => new DropsLayer(ctx, dest),
};

/**
 * AudioEngine owns the AudioContext and the master chain:
 *
 *   layers → compressor → masterGain (+makeup) → limiter → fadeGain → analyser → destination
 *
 * - rain, wind, drops are generated sample-by-sample in an AudioWorklet
 *   (js/dsp/*), thunder strikes are rendered in a Web Worker
 * - masterGain: user's overall volume (v²)
 * - fadeGain:   start/stop fades and the sleep-timer fade-out (independent of
 *               the user's volume, so moving the slider never breaks a fade)
 */
export class AudioEngine {
  /** @param {HTMLAudioElement} keepAliveEl */
  constructor(keepAliveEl) {
    this.keepAliveEl = keepAliveEl;
    this.ctx = null;
    this.layers = {};
    this.settings = { master: 0.7, layers: {} };
    this.playing = false;
    this.fading = false;
    this._tick = null;
    this._ready = null;
  }

  get isPlaying() { return this.playing; }

  /** Lazily build the audio graph (must be triggered by a user gesture). */
  _ensure() {
    if (this._ready) return this._ready;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx({ latencyHint: 'playback' });
    this.ctx = ctx;
    ctx.resume(); // inside the gesture – required on iOS

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 10;
    this.compressor.ratio.value = 3;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.3;

    this.masterGain = ctx.createGain();
    this.fadeGain = ctx.createGain();
    this.fadeGain.gain.value = 0;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    // brick-wall-ish limiter: the makeup gain may push peaks over 0 dBFS
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.15;

    this.compressor.connect(this.masterGain).connect(this.limiter).connect(this.fadeGain)
      .connect(this.analyser).connect(ctx.destination);

    this._ready = ctx.audioWorklet
      .addModule(new URL('./worklet/storm-processor.js', import.meta.url))
      .then(() => {
        for (const [id, make] of Object.entries(LAYER_FACTORIES)) {
          const layer = make(ctx, this.compressor);
          layer.start();
          this.layers[id] = layer;
        }
        this._applyAll();
      });
    return this._ready;
  }

  _applyAll() {
    this.setMaster(this.settings.master);
    for (const [id, s] of Object.entries(this.settings.layers)) this.setLayer(id, s, true);
  }

  setMaster(v) {
    this.settings.master = v;
    if (!this.ctx) return;
    const g = this.masterGain.gain;
    g.cancelScheduledValues(this.ctx.currentTime);
    g.setTargetAtTime(v ** 1.5 * MAKEUP_GAIN, this.ctx.currentTime, 0.08);
  }

  /** @param {string} id @param {{enabled?: boolean, intensity?: number, volume?: number, surface?: string}} s */
  setLayer(id, s, instant = false) {
    this.settings.layers[id] = { ...this.settings.layers[id], ...s };
    const layer = this.layers[id];
    if (!layer) return;
    if (s.volume !== undefined) layer.setVolume(s.volume);
    if (s.intensity !== undefined) layer.setIntensity(s.intensity);
    if (s.surface !== undefined && layer.setSurface) layer.setSurface(s.surface);
    if (s.enabled !== undefined) layer.setEnabled(s.enabled, instant ? 0.05 : 1.5);
  }

  async play() {
    const ready = this._ensure();
    const { ctx } = this;
    // iOS: allow playback with the silent switch on / screen locked
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* unsupported */ }
    this._startKeepAlive();
    await ctx.resume();
    await ready;

    this.fading = false;
    const g = this.fadeGain.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(1, ctx.currentTime + 2.5);

    this.playing = true;
    if (!this._tick) {
      this._tick = setInterval(() => this._onTick(), 100);
      this._onTick();
    }
  }

  async pause(fadeSeconds = 0.8) {
    if (!this.ctx || !this.playing) return;
    this.playing = false;
    this.fading = false;
    const { ctx } = this;
    const g = this.fadeGain.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(0, ctx.currentTime + fadeSeconds);
    await new Promise((r) => setTimeout(r, fadeSeconds * 1000 + 60));
    if (this.playing) return; // resumed meanwhile
    clearInterval(this._tick);
    this._tick = null;
    this.keepAliveEl.pause();
    await ctx.suspend();
  }

  /** Sleep-timer fade, scheduled on the audio clock (robust to JS throttling). */
  fadeOut(seconds) {
    if (!this.ctx || !this.playing) return;
    this.fading = true;
    const { ctx } = this;
    const g = this.fadeGain.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    // exponential-feeling fade: most of the drop happens early but ends at 0
    g.setTargetAtTime(0, ctx.currentTime, seconds / 4);
    g.setValueAtTime(0, ctx.currentTime + seconds);
  }

  cancelFade() {
    if (!this.ctx || !this.fading) return;
    this.fading = false;
    const { ctx } = this;
    const g = this.fadeGain.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(1, ctx.currentTime + 2);
  }

  /** RMS of the final output (0..1) – used for the status display & tests. */
  level() {
    if (!this.analyser) return 0;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  _onTick() {
    const now = this.ctx.currentTime;
    for (const layer of Object.values(this.layers)) layer.tick(now);
  }

  /**
   * A silent looping <audio> element keeps the media session alive on mobile
   * (lock-screen controls, fewer background suspensions).
   */
  _startKeepAlive() {
    const el = this.keepAliveEl;
    if (!el) return;
    if (!el.src) {
      el.src = URL.createObjectURL(silentWav());
      el.loop = true;
      el.volume = 0.01;
    }
    el.play().catch(() => { /* not critical */ });
  }
}

/** 1 second of 8 kHz mono silence as a WAV blob. */
function silentWav() {
  const sr = 8000, n = sr;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE');
  w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  return new Blob([buf], { type: 'audio/wav' });
}
