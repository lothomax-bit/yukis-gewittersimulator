/**
 * Pure playback planning logic for Alexa AudioPlayer directives,
 * seamless looping via PlaybackNearlyFinished, and sleep-timer fade-out.
 */
import {
  DEFAULT_TRACK_DURATION_SEC,
  DEFAULT_FADE_DURATION_SEC,
  getTrackById,
} from './catalog.js';

export const DEFAULT_TRACK_DURATION_MS = DEFAULT_TRACK_DURATION_SEC * 1000;
export const DEFAULT_FADE_DURATION_MS = DEFAULT_FADE_DURATION_SEC * 1000;

/**
 * Parses an Alexa AMAZON.DURATION ISO-8601 string (e.g. PT30M, PT1H, PT1H15M)
 * into minutes, clamped to [1, 360]. Returns null if invalid.
 */
export function parseIsoDurationMinutes(iso) {
  if (typeof iso !== 'string') return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  const hours = Number(m[1] || 0);
  const mins = Number(m[2] || 0);
  const secs = Number(m[3] || 0);
  const totalMin = hours * 60 + mins + (secs > 0 ? Math.ceil(secs / 60) : 0);
  if (totalMin <= 0) return null;
  return Math.min(360, Math.max(1, totalMin));
}

/**
 * Formats remaining milliseconds into a natural German speech phrase.
 */
export function formatRemainingDe(remainingMs) {
  const totalMin = Math.max(1, Math.ceil(remainingMs / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) {
    return `${h === 1 ? 'eine Stunde' : `${h} Stunden`} und ${m === 1 ? 'eine Minute' : `${m} Minuten`}`;
  }
  if (h > 0) return h === 1 ? 'eine Stunde' : `${h} Stunden`;
  return m === 1 ? 'eine Minute' : `${m} Minuten`;
}

/** Encodes playback metadata in the AudioPlayer stream token. */
export function buildToken({ trackId, isFadeOut = false, seq = 1 }) {
  return JSON.stringify({ trackId, isFadeOut: Boolean(isFadeOut), seq });
}

export function parseToken(token) {
  if (typeof token !== 'string') return null;
  try {
    const obj = JSON.parse(token);
    if (obj && typeof obj.trackId === 'string') {
      return {
        trackId: obj.trackId,
        isFadeOut: Boolean(obj.isFadeOut),
        seq: Number(obj.seq) || 1,
      };
    }
  } catch { /* ignore malformed token */ }
  return null;
}

export function audioFilename(trackId, isFadeOut = false) {
  return isFadeOut ? `${trackId}-fadeout.mp3` : `${trackId}.mp3`;
}

function buildMetadata(trackId, isFadeOut) {
  const track = getTrackById(trackId);
  return {
    title: track ? track.name : 'Yukis Gewittersimulator',
    subtitle: isFadeOut ? 'Yukis Gewittersimulator – Ausblenden' : 'Yukis Gewittersimulator',
  };
}

/**
 * Creates an AudioPlayer.Play directive for immediate playback (REPLACE_ALL).
 * Automatically handles short sleep timers by jumping straight into the
 * fade-out track or computing a start offset so the fade-out lands on time.
 */
export async function planImmediatePlay({
  trackId,
  timerEndEpochMs = null,
  offsetInMilliseconds = 0,
  nowMs = Date.now(),
  resolveUrl,
  trackDurationMs = DEFAULT_TRACK_DURATION_MS,
  fadeDurationMs = DEFAULT_FADE_DURATION_MS,
}) {
  let isFadeOut = false;
  let offset = Math.max(0, Math.floor(offsetInMilliseconds));

  if (timerEndEpochMs && timerEndEpochMs > nowMs) {
    const remainingMs = timerEndEpochMs - nowMs;
    if (remainingMs <= fadeDurationMs) {
      // Directly start fade-out track at the offset that ends exactly at timerEndEpochMs
      isFadeOut = true;
      offset = Math.max(0, fadeDurationMs - remainingMs);
    } else if (remainingMs < trackDurationMs + fadeDurationMs) {
      // Trim the single loop before the fade-out so the total duration matches remainingMs
      const loopPlayMs = remainingMs - fadeDurationMs;
      offset = Math.max(0, trackDurationMs - loopPlayMs);
    }
  }

  const filename = audioFilename(trackId, isFadeOut);
  const url = await resolveUrl(filename);
  const token = buildToken({ trackId, isFadeOut, seq: 1 });

  return {
    type: 'AudioPlayer.Play',
    playBehavior: 'REPLACE_ALL',
    audioItem: {
      stream: {
        token,
        url,
        offsetInMilliseconds: offset,
      },
      metadata: buildMetadata(trackId, isFadeOut),
    },
  };
}

/**
 * Decides what to enqueue on AudioPlayer.PlaybackNearlyFinished.
 * Returns an AudioPlayer.Play (ENQUEUE) directive, or null if playback
 * should naturally stop (e.g. fade-out track is finishing).
 */
export async function planNextEnqueue({
  currentToken,
  state,
  nowMs = Date.now(),
  resolveUrl,
  trackDurationMs = DEFAULT_TRACK_DURATION_MS,
  fadeDurationMs = DEFAULT_FADE_DURATION_MS,
}) {
  const parsed = parseToken(currentToken);
  const trackId = state.trackId || parsed?.trackId || 'sommergewitter';
  const nextSeq = (parsed?.seq || 1) + 1;

  // After a fade-out track finishes, stop silently
  if (parsed?.isFadeOut) return null;

  let isFadeOut = false;
  let offset = 0;

  if (state.timerEndEpochMs) {
    // PlaybackNearlyFinished fires a few seconds before the current track ends
    const remainingMs = state.timerEndEpochMs - nowMs;
    if (remainingMs <= 5000) {
      return null;
    }
    if (remainingMs <= fadeDurationMs + 15000) {
      isFadeOut = true;
      offset = Math.max(0, fadeDurationMs - Math.min(fadeDurationMs, remainingMs));
    } else if (remainingMs < trackDurationMs + fadeDurationMs) {
      const loopPlayMs = remainingMs - fadeDurationMs;
      offset = Math.max(0, trackDurationMs - loopPlayMs);
    }
  }

  const filename = audioFilename(trackId, isFadeOut);
  const url = await resolveUrl(filename);
  const token = buildToken({ trackId, isFadeOut, seq: nextSeq });

  return {
    type: 'AudioPlayer.Play',
    playBehavior: 'ENQUEUE',
    audioItem: {
      stream: {
        token,
        expectedPreviousToken: currentToken,
        url,
        offsetInMilliseconds: offset,
      },
      metadata: buildMetadata(trackId, isFadeOut),
    },
  };
}
