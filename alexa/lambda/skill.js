/**
 * Core Alexa Skill request router and response builder for
 * Yukis Gewittersimulator (ASK v2 JSON protocol, zero external dependencies).
 */
import {
  getTrackById,
  LAYER_NAMES_DE,
  SURFACE_NAMES_DE,
} from './catalog.js';
import {
  defaultSkillState,
  sanitizeSkillState,
  applyPresetToState,
  toggleLayer,
  adjustLayer,
  setSurface,
  cyclePreset,
} from './track-matcher.js';
import {
  parseIsoDurationMinutes,
  formatRemainingDe,
  parseToken,
  planImmediatePlay,
  planNextEnqueue,
  DEFAULT_TRACK_DURATION_MS,
  DEFAULT_FADE_DURATION_MS,
} from './playback-planner.js';

/** Extracts the canonical slot ID (via Entity Resolution) or falls back to raw value. */
export function resolveSlotId(intent, slotName) {
  const slot = intent?.slots?.[slotName];
  if (!slot) return null;
  const authorities = slot.resolutions?.resolutionsPerAuthority || [];
  for (const auth of authorities) {
    if (auth.status?.code === 'ER_SUCCESS_MATCH' && auth.values?.length > 0) {
      const val = auth.values[0].value;
      if (val?.id) return val.id;
      if (val?.name) return val.name.toLowerCase();
    }
  }
  return typeof slot.value === 'string' && slot.value.trim()
    ? slot.value.trim().toLowerCase()
    : null;
}

function getUserId(envelope) {
  return (
    envelope?.context?.System?.user?.userId ||
    envelope?.session?.user?.userId ||
    'anonymous'
  );
}

function buildResponse({ speech = null, reprompt = null, directives = [], shouldEndSession = true } = {}) {
  const response = {};
  if (speech) {
    response.outputSpeech = { type: 'PlainText', text: speech };
  }
  if (reprompt) {
    response.reprompt = { outputSpeech: { type: 'PlainText', text: reprompt } };
  }
  if (directives.length > 0) {
    response.directives = directives;
  }
  if (shouldEndSession !== undefined) {
    response.shouldEndSession = shouldEndSession;
  }
  return { version: '1.0', response };
}

/**
 * Creates a self-contained Alexa skill handler.
 *
 * @param {object} deps
 * @param {(filename: string) => Promise<string>} deps.resolveUrl
 * @param {{ load: (userId: string) => Promise<any>, save: (userId: string, state: any) => Promise<void> }} deps.store
 * @param {() => number} [deps.now]
 * @param {number} [deps.trackDurationMs]
 * @param {number} [deps.fadeDurationMs]
 */
export function createSkill({
  resolveUrl,
  store,
  now = () => Date.now(),
  trackDurationMs = DEFAULT_TRACK_DURATION_MS,
  fadeDurationMs = DEFAULT_FADE_DURATION_MS,
}) {
  async function loadState(userId) {
    try {
      const raw = await store.load(userId);
      const state = sanitizeSkillState(raw);
      // Clear expired timers automatically
      if (state.timerEndEpochMs && state.timerEndEpochMs <= now()) {
        state.timerEndEpochMs = null;
      }
      return state;
    } catch {
      return defaultSkillState();
    }
  }

  async function saveState(userId, state) {
    try {
      await store.save(userId, state);
    } catch (err) {
      console.error('Failed to persist skill state:', err);
    }
  }

  async function playResponse(userId, state, speech, offsetInMilliseconds = 0) {
    await saveState(userId, state);
    const directive = await planImmediatePlay({
      trackId: state.trackId,
      timerEndEpochMs: state.timerEndEpochMs,
      offsetInMilliseconds,
      nowMs: now(),
      resolveUrl,
      trackDurationMs,
      fadeDurationMs,
    });
    return buildResponse({
      speech,
      directives: [directive],
      shouldEndSession: true,
    });
  }

  return async function handleEnvelope(envelope) {
    const req = envelope?.request;
    if (!req || !req.type) {
      return buildResponse({ speech: 'Entschuldigung, ich konnte die Anfrage nicht verstehen.' });
    }

    const userId = getUserId(envelope);
    const state = await loadState(userId);
    const audioCtx = envelope?.context?.AudioPlayer;

    // --- AudioPlayer lifecycle events (must NOT contain outputSpeech) ---
    if (req.type === 'AudioPlayer.PlaybackNearlyFinished') {
      const directive = await planNextEnqueue({
        currentToken: req.token,
        state,
        nowMs: now(),
        resolveUrl,
        trackDurationMs,
        fadeDurationMs,
      });
      return {
        version: '1.0',
        response: directive ? { directives: [directive] } : {},
      };
    }

    if (req.type === 'AudioPlayer.PlaybackStopped') {
      const offset = typeof req.offsetInMilliseconds === 'number' ? req.offsetInMilliseconds : 0;
      await saveState(userId, { ...state, pausedOffsetMs: offset });
      return { version: '1.0', response: {} };
    }

    if (req.type === 'AudioPlayer.PlaybackFinished') {
      const parsed = parseToken(req.token);
      if (parsed?.isFadeOut && state.timerEndEpochMs) {
        await saveState(userId, { ...state, timerEndEpochMs: null, pausedOffsetMs: 0 });
      }
      return { version: '1.0', response: {} };
    }

    if (req.type === 'AudioPlayer.PlaybackStarted' || req.type === 'AudioPlayer.PlaybackFailed') {
      if (req.type === 'AudioPlayer.PlaybackFailed') {
        console.error('AudioPlayer.PlaybackFailed:', JSON.stringify(req.error || {}));
      }
      return { version: '1.0', response: {} };
    }

    if (req.type === 'SessionEndedRequest' || req.type === 'System.ExceptionEncountered') {
      if (req.type === 'System.ExceptionEncountered') {
        console.error('System.ExceptionEncountered:', JSON.stringify(req.error || {}));
      }
      return { version: '1.0', response: {} };
    }

    // --- LaunchRequest ---
    if (req.type === 'LaunchRequest') {
      const track = getTrackById(state.trackId);
      const speech = `Willkommen bei Yukis Gewittersimulator. Ich starte ${track?.name || 'Sommergewitter'}.`;
      return playResponse(userId, state, speech, 0);
    }

    // --- IntentRequest ---
    if (req.type !== 'IntentRequest') {
      return buildResponse({ speech: 'Das kann ich leider nicht ausführen.' });
    }

    const intent = req.intent;
    const name = intent?.name;

    switch (name) {
      case 'PlayPresetIntent': {
        const presetId = resolveSlotId(intent, 'preset');
        const next = presetId ? applyPresetToState(state, presetId) : null;
        if (!next) {
          return buildResponse({
            speech: 'Welches Preset möchtest du hören? Verfügbar sind Sommergewitter, Sanfter Landregen, Fernes Grollen und Sturmnacht.',
            reprompt: 'Sag zum Beispiel: spiel Sommergewitter oder Sturmnacht.',
            shouldEndSession: false,
          });
        }
        const rawDur = intent?.slots?.duration?.value;
        const mins = parseIsoDurationMinutes(rawDur);
        if (mins) {
          next.timerEndEpochMs = now() + mins * 60000;
        }
        const track = getTrackById(next.trackId);
        const timerText = mins ? ` für ${formatRemainingDe(mins * 60000)}` : '';
        return playResponse(userId, next, `Ich starte ${track.name}${timerText}.`, 0);
      }

      case 'ToggleLayerIntent': {
        const layerId = resolveSlotId(intent, 'layer');
        const toggleState = resolveSlotId(intent, 'state');
        if (!layerId || (toggleState !== 'on' && toggleState !== 'off')) {
          return buildResponse({
            speech: 'Welche Ebene soll ich ein- oder ausschalten? Sag zum Beispiel: ohne Donner oder mit Wind.',
            reprompt: 'Du kannst Donner, Regen, Wind oder Tropfen ein- oder ausschalten.',
            shouldEndSession: false,
          });
        }
        const enabled = toggleState === 'on';
        const next = toggleLayer(state, layerId, enabled);
        const track = getTrackById(next.trackId);
        const layerName = LAYER_NAMES_DE[layerId] || layerId;
        const speech = `${layerName} ${enabled ? 'eingeschaltet' : 'ausgeschaltet'}. Ich spiele ${track.name}.`;
        return playResponse(userId, next, speech, 0);
      }

      case 'AdjustLayerIntent': {
        const layerId = resolveSlotId(intent, 'layer');
        const direction = resolveSlotId(intent, 'direction');
        if (!layerId || (direction !== 'more' && direction !== 'less')) {
          return buildResponse({
            speech: 'Was soll ich anpassen? Sag zum Beispiel: mehr Wind oder weniger Donner.',
            reprompt: 'Sag zum Beispiel: mehr Regen oder weniger Wind.',
            shouldEndSession: false,
          });
        }
        const next = adjustLayer(state, layerId, direction);
        const track = getTrackById(next.trackId);
        const layerName = LAYER_NAMES_DE[layerId] || layerId;
        const speech = `${direction === 'more' ? 'Mehr' : 'Weniger'} ${layerName}. Ich spiele ${track.name}.`;
        return playResponse(userId, next, speech, 0);
      }

      case 'SetSurfaceIntent': {
        const surfaceId = resolveSlotId(intent, 'surface');
        const next = surfaceId ? setSurface(state, surfaceId) : null;
        if (!next) {
          return buildResponse({
            speech: 'Welche Oberfläche möchtest du? Du kannst zwischen Fenster, Blechdach, Pfütze und Zeltplane wählen.',
            reprompt: 'Sag zum Beispiel: Tropfen auf Blechdach oder Regen auf der Zeltplane.',
            shouldEndSession: false,
          });
        }
        const track = getTrackById(next.trackId);
        const surfName = SURFACE_NAMES_DE[surfaceId] || surfaceId;
        return playResponse(userId, next, `Oberfläche auf ${surfName} gestellt. Ich spiele ${track.name}.`, 0);
      }

      case 'SetTimerIntent': {
        const rawDur = intent?.slots?.duration?.value;
        const mins = parseIsoDurationMinutes(rawDur);
        if (!mins) {
          return buildResponse({
            speech: 'Für wie lange soll ich den Sleep-Timer stellen? Sag zum Beispiel: dreißig Minuten.',
            reprompt: 'Wie lange soll das Gewitter laufen?',
            shouldEndSession: false,
          });
        }
        const next = { ...state, timerEndEpochMs: now() + mins * 60000 };
        const offset = audioCtx?.offsetInMilliseconds || 0;
        const durText = formatRemainingDe(mins * 60000);
        return playResponse(
          userId,
          next,
          `Sleep-Timer auf ${durText} gestellt. In der letzten Minute blende ich sanft aus.`,
          offset,
        );
      }

      case 'CancelTimerIntent': {
        const next = { ...state, timerEndEpochMs: null };
        const offset = audioCtx?.offsetInMilliseconds || 0;
        return playResponse(userId, next, 'Sleep-Timer abgebrochen. Das Gewitter läuft endlos weiter.', offset);
      }

      case 'StatusIntent': {
        const track = getTrackById(state.trackId);
        const parts = [`Aktuell läuft ${track?.name || 'Sommergewitter'}.`];
        if (state.layers.drops?.enabled && state.layers.drops.surface) {
          parts.push(`Tropfen auf ${SURFACE_NAMES_DE[state.layers.drops.surface]}.`);
        }
        if (state.timerEndEpochMs && state.timerEndEpochMs > now()) {
          parts.push(`Der Sleep-Timer läuft noch ${formatRemainingDe(state.timerEndEpochMs - now())}.`);
        } else {
          parts.push('Kein Sleep-Timer aktiv.');
        }
        return buildResponse({ speech: parts.join(' '), shouldEndSession: true });
      }

      case 'AMAZON.PauseIntent': {
        const offset = typeof audioCtx?.offsetInMilliseconds === 'number'
          ? audioCtx.offsetInMilliseconds
          : state.pausedOffsetMs;
        await saveState(userId, { ...state, pausedOffsetMs: offset });
        return buildResponse({
          directives: [{ type: 'AudioPlayer.Stop' }],
          shouldEndSession: true,
        });
      }

      case 'AMAZON.ResumeIntent': {
        return playResponse(userId, state, null, state.pausedOffsetMs || 0);
      }

      case 'AMAZON.StopIntent':
      case 'AMAZON.CancelIntent': {
        await saveState(userId, { ...state, timerEndEpochMs: null, pausedOffsetMs: 0 });
        return buildResponse({
          speech: 'Gute Nacht!',
          directives: [{ type: 'AudioPlayer.Stop' }],
          shouldEndSession: true,
        });
      }

      case 'AMAZON.NextIntent': {
        const next = cyclePreset(state, 1);
        const track = getTrackById(next.trackId);
        return playResponse(userId, next, `Nächstes Preset: ${track.name}.`, 0);
      }

      case 'AMAZON.PreviousIntent': {
        const next = cyclePreset(state, -1);
        const track = getTrackById(next.trackId);
        return playResponse(userId, next, `Vorheriges Preset: ${track.name}.`, 0);
      }

      case 'AMAZON.StartOverIntent': {
        return playResponse(userId, state, null, 0);
      }

      case 'AMAZON.LoopOnIntent': {
        const next = { ...state, timerEndEpochMs: null };
        return playResponse(userId, next, 'Endlosschleife ist aktiv.', audioCtx?.offsetInMilliseconds || 0);
      }

      case 'AMAZON.LoopOffIntent': {
        return buildResponse({
          speech: 'Du kannst stattdessen einen Sleep-Timer setzen, zum Beispiel: Sleep-Timer auf dreißig Minuten.',
          shouldEndSession: true,
        });
      }

      case 'AMAZON.ShuffleOnIntent':
      case 'AMAZON.ShuffleOffIntent':
      case 'AMAZON.RepeatIntent': {
        const track = getTrackById(state.trackId);
        return playResponse(userId, state, `Ich spiele ${track?.name || 'Sommergewitter'}.`, 0);
      }

      case 'AMAZON.HelpIntent': {
        return buildResponse({
          speech:
            'Du kannst Presets wie Sommergewitter, Sanfter Landregen, Fernes Grollen oder Sturmnacht starten. ' +
            'Außerdem kannst du einzelne Ebenen steuern, zum Beispiel: ohne Donner, mehr Wind, oder Tropfen auf Blechdach. ' +
            'Für einen Sleep-Timer sag einfach: für dreißig Minuten. Was möchtest du hören?',
          reprompt: 'Sag zum Beispiel: spiel Sommergewitter für dreißig Minuten.',
          shouldEndSession: false,
        });
      }

      case 'AMAZON.FallbackIntent':
      default: {
        return buildResponse({
          speech:
            'Das habe ich leider nicht verstanden. Sag zum Beispiel: spiel Sturmnacht, ohne Donner, Tropfen auf Zeltplane, oder Sleep-Timer auf dreißig Minuten.',
          reprompt: 'Was möchtest du hören?',
          shouldEndSession: false,
        });
      }
    }
  };
}
