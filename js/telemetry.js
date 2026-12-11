/**
 * Lightweight, privacy-first, cookieless telemetry client.
 *
 * Sends only coarse, anonymous event counts (`visit`, `pwa_open`, `install`, `play`)
 * and a coarse platform bucket (`ios`, `android`, `desktop`, `other`) to your own
 * self-hosted worker endpoint. No cookies, no user IDs, no IP storage.
 *
 * Set `TELEMETRY_ENDPOINT` to your deployed Cloudflare Worker URL
 * (e.g. 'https://gewitter-stats.<dein-name>.workers.dev').
 * While empty, telemetry is a silent no-op.
 */

export const TELEMETRY_ENDPOINT = '';

export const VALID_EVENTS = new Set(['visit', 'pwa_open', 'install', 'play']);

const SESSION_STARTED_KEY = 'gewitter:telemetry:session';
const SESSION_PLAY_KEY = 'gewitter:telemetry:play';
const INSTALL_COUNTED_KEY = 'gewitter:telemetry:installed';

/** Coarse platform bucket without storing raw user-agent strings. */
export function detectPlatform(nav = globalThis.navigator) {
  if (!nav) return 'other';
  const ua = String(nav.userAgent || '');
  const platform = String(nav.platform || '');
  const touchPoints = Number(nav.maxTouchPoints || 0);

  if (/iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) {
    return 'desktop';
  }
  return 'other';
}

/** True when launched from home screen / installed PWA window. */
export function isStandaloneMode(win = globalThis.window) {
  if (!win) return false;
  try {
    if (win.matchMedia?.('(display-mode: standalone)').matches) return true;
  } catch { /* ignore */ }
  if (win.navigator?.standalone === true) return true;
  try {
    const params = new URLSearchParams(win.location?.search || '');
    if (params.get('source') === 'pwa') return true;
  } catch { /* ignore */ }
  return false;
}

function cleanSourceParam(win) {
  try {
    if (!win?.location?.search || !win.history?.replaceState) return;
    const url = new URL(win.location.href);
    if (!url.searchParams.has('source')) return;
    url.searchParams.delete('source');
    const clean = url.pathname + (url.searchParams.toString() ? `?${url.searchParams}` : '') + url.hash;
    win.history.replaceState(null, '', clean);
  } catch { /* ignore */ }
}

function safeGet(store, key) {
  try { return store?.getItem(key) ?? null; } catch { return null; }
}

function safeSet(store, key, value) {
  try { store?.setItem(key, value); } catch { /* ignore */ }
}

/**
 * Creates a fail-silent telemetry client.
 * All browser globals are injectable for unit testing.
 */
export function createTelemetry({
  endpoint = TELEMETRY_ENDPOINT,
  win = globalThis.window,
  nav = globalThis.navigator,
  localStore = globalThis.localStorage,
  sessionStore = globalThis.sessionStorage,
  fetchFn = globalThis.fetch?.bind(globalThis),
  sendBeaconFn = globalThis.navigator?.sendBeacon?.bind(globalThis.navigator),
} = {}) {
  const baseUrl = String(endpoint || '').replace(/\/+$/, '');
  const hitUrl = baseUrl ? `${baseUrl}/hit` : '';
  const platform = detectPlatform(nav);

  function send(event) {
    if (!hitUrl || !VALID_EVENTS.has(event)) return false;
    const body = JSON.stringify({ event, platform });
    try {
      if (typeof sendBeaconFn === 'function') {
        const blob = new Blob([body], { type: 'text/plain' });
        if (sendBeaconFn(hitUrl, blob)) return true;
      }
      if (typeof fetchFn === 'function') {
        fetchFn(hitUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body,
          keepalive: true,
          mode: 'cors',
        }).catch(() => {});
        return true;
      }
    } catch { /* fail silently – never disrupt audio or UI */ }
    return false;
  }

  /** Record one visit or installed-PWA open per browser session. */
  function trackSessionStart() {
    const standalone = isStandaloneMode(win);
    if (standalone) cleanSourceParam(win);

    if (safeGet(sessionStore, SESSION_STARTED_KEY)) return;
    safeSet(sessionStore, SESSION_STARTED_KEY, '1');

    if (standalone) {
      send('pwa_open');
      // iOS Safari never fires `appinstalled`, so count the first standalone launch once.
      if (!safeGet(localStore, INSTALL_COUNTED_KEY)) {
        safeSet(localStore, INSTALL_COUNTED_KEY, '1');
        send('install');
      }
    } else {
      send('visit');
    }
  }

  /** Record an explicit PWA installation (`appinstalled` event) at most once per device. */
  function trackInstall() {
    if (safeGet(localStore, INSTALL_COUNTED_KEY)) return;
    safeSet(localStore, INSTALL_COUNTED_KEY, '1');
    send('install');
  }

  /** Record once per session that the user actually started playback. */
  function trackPlay() {
    if (safeGet(sessionStore, SESSION_PLAY_KEY)) return;
    safeSet(sessionStore, SESSION_PLAY_KEY, '1');
    send('play');
  }

  return {
    get enabled() { return Boolean(hitUrl); },
    platform,
    send,
    trackSessionStart,
    trackInstall,
    trackPlay,
  };
}
