import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PRESETS } from '../js/state.js';
import { TRACK_CATALOG, getTrackById } from '../alexa/lambda/catalog.js';
import {
  defaultSkillState,
  applyPresetToState,
  toggleLayer,
  adjustLayer,
  setSurface,
  resolveBestTrack,
} from '../alexa/lambda/track-matcher.js';
import {
  parseIsoDurationMinutes,
  formatRemainingDe,
  parseToken,
  planImmediatePlay,
  planNextEnqueue,
} from '../alexa/lambda/playback-planner.js';
import { createSkill } from '../alexa/lambda/skill.js';

const __dir = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dir, '..');

function makeTestSkill(initialNow = 1_700_000_000_000) {
  let currentNow = initialNow;
  const mem = new Map();
  const handle = createSkill({
    resolveUrl: async (file) => `https://example.test/audio/${file}`,
    store: {
      async load(uid) { return mem.get(uid) || null; },
      async save(uid, st) { mem.set(uid, structuredClone(st)); },
    },
    now: () => currentNow,
    trackDurationMs: 300_000,
    fadeDurationMs: 60_000,
  });
  return {
    handle,
    mem,
    advanceMs(ms) { currentNow += ms; },
    getNow() { return currentNow; },
  };
}

function intentEnvelope(intentName, slots = {}, audioPlayerCtx = undefined) {
  const formattedSlots = {};
  for (const [k, v] of Object.entries(slots)) {
    if (typeof v === 'object' && v !== null) {
      formattedSlots[k] = {
        name: k,
        value: v.value,
        resolutions: v.id
          ? {
            resolutionsPerAuthority: [{
              status: { code: 'ER_SUCCESS_MATCH' },
              values: [{ value: { id: v.id, name: v.value } }],
            }],
          }
          : undefined,
      };
    } else {
      formattedSlots[k] = { name: k, value: String(v) };
    }
  }
  return {
    version: '1.0',
    context: {
      System: { user: { userId: 'amzn1.ask.account.TEST' } },
      ...(audioPlayerCtx ? { AudioPlayer: audioPlayerCtx } : {}),
    },
    request: {
      type: 'IntentRequest',
      intent: { name: intentName, slots: formattedSlots },
    },
  };
}

test('alexa catalog contains every web-app preset with matching parameters', () => {
  for (const p of PRESETS) {
    const track = getTrackById(p.id);
    assert.ok(track, `missing preset ${p.id} in TRACK_CATALOG`);
    assert.equal(track.preset, true);
    assert.deepEqual(track.layers, p.layers);
  }
  assert.ok(TRACK_CATALOG.length >= 12);
});

test('interaction model and skill manifest are valid JSON and include all custom intents', () => {
  const manifest = JSON.parse(readFileSync(join(rootDir, 'alexa/skill-package/skill.json'), 'utf8'));
  const hasAudioPlayer = manifest.manifest.apis.custom.interfaces.some((i) => i.type === 'AUDIO_PLAYER');
  assert.equal(hasAudioPlayer, true);

  const model = JSON.parse(
    readFileSync(join(rootDir, 'alexa/skill-package/interactionModels/custom/de-DE.json'), 'utf8'),
  );
  const intentNames = new Set(model.interactionModel.languageModel.intents.map((i) => i.name));
  for (const required of [
    'PlayPresetIntent',
    'ToggleLayerIntent',
    'AdjustLayerIntent',
    'SetSurfaceIntent',
    'SetTimerIntent',
    'CancelTimerIntent',
    'StatusIntent',
    'AMAZON.PauseIntent',
    'AMAZON.ResumeIntent',
    'AMAZON.StopIntent',
    'AMAZON.CancelIntent',
    'AMAZON.HelpIntent',
  ]) {
    assert.ok(intentNames.has(required), `missing intent ${required}`);
  }
});

test('track-matcher resolves presets, layer toggles, wind adjustments and all 4 surfaces', () => {
  const base = defaultSkillState();
  assert.equal(base.trackId, 'sommergewitter');

  // Ohne Donner → Regen ans Fenster
  const noThunder = toggleLayer(base, 'thunder', false);
  assert.equal(noThunder.layers.thunder.enabled, false);
  assert.equal(noThunder.trackId, 'regen-glas');

  // Tropfen auf Blechdach (ohne Donner bleibt ohne Donner!)
  const metalNoThunder = setSurface(noThunder, 'metal');
  assert.equal(metalNoThunder.trackId, 'regen-blech');

  // Tropfen auf Zeltplane (mit Gewitter)
  const tarpStorm = setSurface(base, 'tarp');
  assert.equal(tarpStorm.trackId, 'gewitter-zelt');

  // Tropfen auf Pfütze (mit Gewitter)
  const puddleStorm = setSurface(base, 'puddle');
  assert.equal(puddleStorm.trackId, 'gewitter-pfuetze');

  // Mehr Donner + Wind aus Sommergewitter → Sturmnacht
  let storm = adjustLayer(base, 'thunder', 'more');
  storm = adjustLayer(storm, 'wind', 'more');
  storm = adjustLayer(storm, 'rain', 'more');
  assert.equal(resolveBestTrack(storm).id, 'sturmnacht');

  // Preset direkt anwenden
  const far = applyPresetToState(base, 'fernes-grollen');
  assert.equal(far.trackId, 'fernes-grollen');
});

test('playback-planner parses ISO durations and formats remaining German text', () => {
  assert.equal(parseIsoDurationMinutes('PT30M'), 30);
  assert.equal(parseIsoDurationMinutes('PT1H'), 60);
  assert.equal(parseIsoDurationMinutes('PT1H15M'), 75);
  assert.equal(parseIsoDurationMinutes('PT90S'), 2);
  assert.equal(parseIsoDurationMinutes('invalid'), null);
  assert.equal(formatRemainingDe(60_000), 'eine Minute');
  assert.equal(formatRemainingDe(30 * 60_000), '30 Minuten');
  assert.equal(formatRemainingDe(90 * 60_000), 'eine Stunde und 30 Minuten');
});

test('playback-planner loops endlessly without timer and transitions to fade-out with timer', async () => {
  const resolveUrl = async (f) => `https://example.test/${f}`;
  const state = defaultSkillState();

  // Endless loop without timer
  const first = await planImmediatePlay({ trackId: 'sommergewitter', nowMs: 1000, resolveUrl });
  assert.equal(first.playBehavior, 'REPLACE_ALL');
  assert.equal(first.audioItem.stream.url, 'https://example.test/sommergewitter.mp3');
  assert.equal(first.audioItem.stream.offsetInMilliseconds, 0);

  const next = await planNextEnqueue({
    currentToken: first.audioItem.stream.token,
    state,
    nowMs: 295_000,
    resolveUrl,
  });
  assert.equal(next.playBehavior, 'ENQUEUE');
  assert.equal(next.audioItem.stream.expectedPreviousToken, first.audioItem.stream.token);
  assert.equal(parseToken(next.audioItem.stream.token).isFadeOut, false);

  // With 10-minute timer (600_000 ms): at 55_000 ms remaining → enqueue fade-out
  const timedState = { ...state, timerEndEpochMs: 600_000 };
  const fadeDir = await planNextEnqueue({
    currentToken: next.audioItem.stream.token,
    state: timedState,
    nowMs: 545_000,
    resolveUrl,
  });
  assert.ok(fadeDir);
  assert.equal(fadeDir.playBehavior, 'ENQUEUE');
  assert.equal(fadeDir.audioItem.stream.url, 'https://example.test/sommergewitter-fadeout.mp3');
  assert.equal(parseToken(fadeDir.audioItem.stream.token).isFadeOut, true);

  // After fade-out finishes → returns null (playback stops silently)
  const afterFade = await planNextEnqueue({
    currentToken: fadeDir.audioItem.stream.token,
    state: timedState,
    nowMs: 599_000,
    resolveUrl,
  });
  assert.equal(afterFade, null);
});

test('end-to-end Alexa skill handles Launch, Preset+Timer, Toggle, Surface, Pause, Resume, Stop', async () => {
  const { handle, advanceMs } = makeTestSkill(1_000_000);

  // 1. LaunchRequest
  const launch = await handle({
    version: '1.0',
    context: { System: { user: { userId: 'amzn1.ask.account.TEST' } } },
    request: { type: 'LaunchRequest' },
  });
  assert.equal(launch.response.directives[0].type, 'AudioPlayer.Play');
  assert.match(launch.response.outputSpeech.text, /Sommergewitter/);

  // 2. PlayPresetIntent with 30m timer
  const presetRes = await handle(intentEnvelope('PlayPresetIntent', {
    preset: { id: 'sturmnacht', value: 'Sturmnacht' },
    duration: 'PT30M',
  }));
  assert.match(presetRes.response.outputSpeech.text, /Sturmnacht/);
  assert.match(presetRes.response.outputSpeech.text, /30 Minuten/);
  assert.equal(presetRes.response.directives[0].audioItem.stream.url, 'https://example.test/audio/sturmnacht.mp3');

  // 3. StatusIntent reports remaining timer
  advanceMs(5 * 60_000);
  const statusRes = await handle(intentEnvelope('StatusIntent'));
  assert.match(statusRes.response.outputSpeech.text, /Sturmnacht/);
  assert.match(statusRes.response.outputSpeech.text, /25 Minuten/);

  // 4. ToggleLayerIntent: ohne Donner
  const noThunderRes = await handle(intentEnvelope('ToggleLayerIntent', {
    layer: { id: 'thunder', value: 'Donner' },
    state: { id: 'off', value: 'ohne' },
  }));
  assert.match(noThunderRes.response.outputSpeech.text, /Donner ausgeschaltet/);
  assert.equal(noThunderRes.response.directives[0].audioItem.stream.url, 'https://example.test/audio/regen-blech.mp3');

  // 5. SetSurfaceIntent: Zeltplane
  const surfRes = await handle(intentEnvelope('SetSurfaceIntent', {
    surface: { id: 'tarp', value: 'Zeltplane' },
  }));
  assert.equal(surfRes.response.directives[0].audioItem.stream.url, 'https://example.test/audio/regen-zelt.mp3');

  // 6. Pause & Resume preserves offset
  const pauseRes = await handle(intentEnvelope('AMAZON.PauseIntent', {}, { offsetInMilliseconds: 42_000 }));
  assert.equal(pauseRes.response.directives[0].type, 'AudioPlayer.Stop');

  const resumeRes = await handle(intentEnvelope('AMAZON.ResumeIntent'));
  assert.equal(resumeRes.response.directives[0].type, 'AudioPlayer.Play');
  assert.equal(resumeRes.response.directives[0].audioItem.stream.offsetInMilliseconds, 42_000);

  // 7. PlaybackNearlyFinished emits ENQUEUE without outputSpeech
  const nearly = await handle({
    version: '1.0',
    context: { System: { user: { userId: 'amzn1.ask.account.TEST' } } },
    request: {
      type: 'AudioPlayer.PlaybackNearlyFinished',
      token: resumeRes.response.directives[0].audioItem.stream.token,
    },
  });
  assert.equal(nearly.response.outputSpeech, undefined);
  assert.equal(nearly.response.directives[0].playBehavior, 'ENQUEUE');

  // 8. StopIntent stops audio cleanly
  const stopRes = await handle(intentEnvelope('AMAZON.StopIntent'));
  assert.equal(stopRes.response.directives[0].type, 'AudioPlayer.Stop');
});
