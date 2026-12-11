/**
 * AudioWorklet processor hosting one continuous generator (rain, wind or drops).
 * The same DSP classes are used by scripts/render-previews.mjs in Node.
 *
 * Messages (port): { intensity?: number, surface?: string, enabled?: boolean }
 */
import { RainGen } from '../../dsp/rain.js';
import { WindGen } from '../../dsp/wind.js';
import { DropsGen } from '../../dsp/drops.js';

const GENERATORS = { rain: RainGen, wind: WindGen, drops: DropsGen };

class StormProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { type, seed = 1 } = options.processorOptions || {};
    const Gen = GENERATORS[type];
    this.gen = new Gen(sampleRate, seed);
    this.enabled = false;
    this.offSamples = 0;
    this.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.intensity !== undefined) this.gen.setIntensity(m.intensity);
      if (m.surface !== undefined && this.gen.setSurface) this.gen.setSurface(m.surface);
      if (m.enabled !== undefined) this.enabled = !!m.enabled;
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    // keep running ~3 s after being disabled so the fade-out stays smooth,
    // then idle to save battery
    if (!this.enabled) {
      if (this.offSamples > sampleRate * 3) return true;
      this.offSamples += n;
    } else {
      this.offSamples = 0;
    }
    L.fill(0);
    if (R !== L) R.fill(0);
    this.gen.process(L, R, n);
    return true;
  }
}

registerProcessor('storm-processor', StormProcessor);
