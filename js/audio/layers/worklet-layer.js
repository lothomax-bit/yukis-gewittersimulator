import { Layer } from './layer.js';

/** A layer whose sound is generated continuously inside the AudioWorklet. */
export class WorkletLayer extends Layer {
  constructor(ctx, destination, type) {
    super(ctx, destination);
    this.type = type;
    this.surface = null;
  }

  start() {
    this.node = new AudioWorkletNode(this.ctx, 'storm-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: { type: this.type, seed: Math.floor(Math.random() * 2 ** 31) },
    });
    this.node.connect(this.input);
    this.node.port.postMessage({ intensity: this.intensity, enabled: this.enabled, surface: this.surface ?? undefined });
  }

  applyIntensity() {
    this.node?.port.postMessage({ intensity: this.intensity });
  }

  onEnabledChange(on) {
    this.node?.port.postMessage({ enabled: on });
  }

  setSurface(surface) {
    this.surface = surface;
    this.node?.port.postMessage({ surface });
  }

  stop() {
    this.node?.disconnect();
    this.node = null;
  }
}
