import { createNoiseBuffers } from './noise.js';
import { RainLayer } from './layers/rain.js';
import { WindLayer } from './layers/wind.js';
import { ThunderLayer } from './layers/thunder.js';
import { DropsLayer } from './layers/drops.js';

const LAYER_CLASSES = {
  thunder: ThunderLayer,
  rain: RainLayer,
  wind: WindLayer,
  drops: DropsLayer,
};

/**
 * AudioEngine owns the AudioContext and the master chain:
 *
 *   layers → compressor → masterGain → fadeGain → analyser → destination
 *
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
  }

  get isPlaying() { return this.playing; }

  /** Lazily build the audio graph (must happen after a user gesture). */
  _ensure() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx({ latencyHint: 'playback' });
    this.ctx = ctx;

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -16;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.01;
    this.compressor.release.value = 0.4;

    this.masterGain = ctx.createGain();
    this.fadeGain = ctx.createGain();
    this.fadeGain.gain.value = 0;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;

    this.compressor.connect(this.masterGain).connect(this.fadeGain).connect(this.analyser).connect(ctx.destination);

    const noise = createNoiseBuffers(ctx);
    for (const [id, Cls] of Object.entries(LAYER_CLASSES)) {
      const layer = new Cls(ctx, noise, this.compressor);
      layer.start();
      this.layers[id] = layer;
    }
    this._applyAll();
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
    g.setTargetAtTime(v * v, this.ctx.currentTime, 0.08);
  }

  /** @param {string} id @param {{enabled?: boolean, intensity?: number, volume?: number}} s */
  setLayer(id, s, instant = false) {
    this.settings.layers[id] = { ...this.settings.layers[id], ...s };
    const layer = this.layers[id];
    if (!layer) return;
    if (s.volume !== undefined) layer.setVolume(s.volume);
    if (s.intensity !== undefined) layer.setIntensity(s.intensity);
    if (s.enabled !== undefined) layer.setEnabled(s.enabled, instant ? 0.05 : 1.5);
  }

  async play() {
    this._ensure();
    const { ctx } = this;
    // iOS: allow playback with the silent switch on / screen locked
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* unsupported */ }
    await ctx.resume();
    this._startKeepAlive();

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
