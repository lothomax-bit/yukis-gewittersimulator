/**
 * Shared noise buffers. Generated once per AudioContext and reused by all layers.
 * Buffers are long (default 12 s) and played with loop=true; with random
 * playback offsets and filtering, the loop point is inaudible.
 */

/** @param {AudioContext} ctx */
export function createNoiseBuffers(ctx, seconds = 12) {
  const length = Math.floor(ctx.sampleRate * seconds);
  return {
    white: makeBuffer(ctx, length, whiteFill),
    pink: makeBuffer(ctx, length, pinkFill),
    brown: makeBuffer(ctx, length, brownFill),
  };
}

function makeBuffer(ctx, length, fill) {
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    fill(data);
    crossfadeEdges(data, Math.floor(ctx.sampleRate * 0.05));
  }
  return buffer;
}

function whiteFill(data) {
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
}

/** Paul Kellet's refined pink noise filter. */
function pinkFill(data) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < data.length; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
    b6 = w * 0.115926;
  }
}

/** Leaky integrator → brown (red) noise. */
function brownFill(data) {
  let last = 0;
  for (let i = 0; i < data.length; i++) {
    const w = Math.random() * 2 - 1;
    last = (last + 0.02 * w) / 1.02;
    data[i] = last * 3.5;
  }
}

/** Blend the tail into the head so the loop has no click. */
function crossfadeEdges(data, n) {
  const len = data.length;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const head = data[i];
    const tail = data[len - n + i];
    data[len - n + i] = tail * (1 - t) + head * t;
  }
}

/** Start a looping noise source at a random offset. */
export function loopSource(ctx, buffer) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.start(ctx.currentTime, Math.random() * buffer.duration);
  return src;
}
