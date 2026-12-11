import { Layer, lerp, rand } from './layer.js';

/**
 * Thunder layer: schedules strikes and plays buffers rendered by
 * js/dsp/thunder.js (physically inspired, see there). Rendering happens in a
 * Web Worker one strike ahead, so playback never waits and the UI never janks.
 *
 * Intensity → shorter gaps between strikes and closer strikes on average.
 */
export class ThunderLayer extends Layer {
  start() {
    this.ready = null;      // AudioBuffer for the next strike
    this.rendering = false;
    this.reqId = 0;
    this.nextStrike = Infinity;
    this.worker = null;
    try {
      this.worker = new Worker(new URL('../thunder-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => this._onRendered(e.data);
      this.worker.onerror = () => {
        // module workers unsupported → render on the main thread instead
        this.worker?.terminate();
        this.worker = null;
        this.rendering = false;
        this._prepare();
      };
    } catch {
      this.worker = null;
    }
    this._prepare();
  }

  /** 0 = far-away grumble, 1 = right overhead. */
  _closeness() {
    const i = this.intensity;
    return Math.min(1, Math.random() ** lerp(2.2, 0.8, i) * lerp(0.6, 1, i));
  }

  _prepare() {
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

  onEnabledChange(on) {
    // first strike soon after enabling, so the user hears what they turned on
    this.nextStrike = on ? this.ctx.currentTime + rand(2, 5) : Infinity;
    if (on) this._prepare();
  }

  /** Average seconds between strikes for the current intensity. */
  meanGap() {
    return lerp(70, 12, this.intensity);
  }

  applyIntensity() {
    if (!this.enabled || !this.ctx) return;
    // if the storm got stronger, pull the next strike closer
    const maxNext = this.ctx.currentTime + this.meanGap() * 1.3;
    if (this.nextStrike > maxNext) this.nextStrike = this.ctx.currentTime + rand(2, this.meanGap());
  }

  tick(now) {
    if (!this.enabled) return;
    if (now + 1.5 < this.nextStrike) return;
    if (!this.ready) { this._prepare(); return; } // still rendering – wait a moment
    const at = Math.max(now + 0.05, this.nextStrike);
    const src = this.ctx.createBufferSource();
    src.buffer = this.ready;
    src.connect(this.input);
    src.start(at);
    src.onended = () => src.disconnect();
    this.ready = null;
    this._prepare();
    this.nextStrike = at + this.meanGap() * rand(0.45, 1.55);
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
  }
}
