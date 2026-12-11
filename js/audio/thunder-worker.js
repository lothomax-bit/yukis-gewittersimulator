/**
 * Module worker: renders thunder strikes off the main thread.
 * In:  { id, sampleRate, closeness, intensity }
 * Out: { id, left, right }  (buffers transferred)
 */
import { renderThunder } from '../dsp/thunder.js';

self.onmessage = (e) => {
  const { id, sampleRate, closeness, intensity } = e.data;
  const { left, right } = renderThunder(sampleRate, { closeness, intensity });
  self.postMessage({ id, left, right }, [left.buffer, right.buffer]);
};
