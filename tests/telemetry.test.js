import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPlatform, isStandaloneMode, createTelemetry } from '../js/telemetry.js';
import { handleRequest } from '../telemetry/worker.js';

function makeStore() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

function makeMockD1() {
  const rows = new Map(); // key: `${day}|${event}|${platform}` -> count
  return {
    rows,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (sql.includes('INSERT INTO daily_stats')) {
                const [day, event, platform] = args;
                const key = `${day}|${event}|${platform}`;
                rows.set(key, (rows.get(key) || 0) + 1);
              }
              return { success: true };
            },
          };
        },
        async all() {
          if (sql.includes('GROUP BY event, platform')) {
            const agg = new Map();
            for (const [key, count] of rows.entries()) {
              const [, event, platform] = key.split('|');
              const k = `${event}|${platform}`;
              agg.set(k, (agg.get(k) || 0) + count);
            }
            return {
              results: [...agg.entries()].map(([k, total]) => {
                const [event, platform] = k.split('|');
                return { event, platform, total };
              }),
            };
          }
          if (sql.includes('GROUP BY day, event')) {
            const agg = new Map();
            for (const [key, count] of rows.entries()) {
              const [day, event] = key.split('|');
              const k = `${day}|${event}`;
              agg.set(k, (agg.get(k) || 0) + count);
            }
            return {
              results: [...agg.entries()]
                .map(([k, total]) => {
                  const [day, event] = k.split('|');
                  return { day, event, total };
                })
                .sort((a, b) => b.day.localeCompare(a.day)),
            };
          }
          return { results: [] };
        },
      };
    },
  };
}

test('detectPlatform classifies iOS, iPadOS, Android, desktop and other', () => {
  assert.equal(detectPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }), 'ios');
  assert.equal(detectPlatform({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), 'ios');
  assert.equal(detectPlatform({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' }), 'android');
  assert.equal(detectPlatform({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), 'desktop');
  assert.equal(detectPlatform({ userAgent: 'CustomBot/1.0' }), 'other');
});

test('isStandaloneMode detects display-mode, navigator.standalone, and ?source=pwa', () => {
  assert.equal(isStandaloneMode({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isStandaloneMode({ navigator: { standalone: true } }), true);
  assert.equal(isStandaloneMode({ location: { search: '?source=pwa' } }), true);
  assert.equal(isStandaloneMode({ location: { search: '' }, navigator: {} }), false);
});

test('telemetry client is a silent no-op when endpoint is empty', () => {
  const sent = [];
  const t = createTelemetry({
    endpoint: '',
    fetchFn: async (...args) => sent.push(args),
    sendBeaconFn: null,
    localStore: makeStore(),
    sessionStore: makeStore(),
    win: { location: { search: '' } },
    nav: { userAgent: 'Android' },
  });
  assert.equal(t.enabled, false);
  t.trackSessionStart();
  t.trackInstall();
  t.trackPlay();
  assert.equal(sent.length, 0);
});

test('telemetry client tracks visit/play once per session and install once per device (including iOS standalone)', () => {
  const sent = [];
  const localStore = makeStore();
  let replacedUrl = null;

  const makeClient = ({ standalone, sessionStore = makeStore() }) => createTelemetry({
    endpoint: 'https://stats.example.workers.dev/',
    win: {
      location: {
        href: standalone ? 'https://lothomax-bit.github.io/yukis-gewittersimulator/?source=pwa' : 'https://lothomax-bit.github.io/yukis-gewittersimulator/',
        search: standalone ? '?source=pwa' : '',
      },
      history: { replaceState: (_s, _t, u) => { replacedUrl = u; } },
      navigator: { standalone },
    },
    nav: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' },
    localStore,
    sessionStore,
    sendBeaconFn: null,
    fetchFn: async (url, init) => {
      sent.push({ url, body: JSON.parse(init.body) });
      return { ok: true };
    },
  });

  // 1. Normal browser session
  const browserSession = makeStore();
  const c1 = makeClient({ standalone: false, sessionStore: browserSession });
  c1.trackSessionStart();
  c1.trackSessionStart(); // deduped within session
  c1.trackPlay();
  c1.trackPlay(); // deduped within session

  assert.deepEqual(sent.map((x) => x.body), [
    { event: 'visit', platform: 'ios' },
    { event: 'play', platform: 'ios' },
  ]);
  assert.equal(sent[0].url, 'https://stats.example.workers.dev/hit');

  // 2. First standalone PWA launch on iOS -> counts pwa_open AND install once, cleans URL
  sent.length = 0;
  const c2 = makeClient({ standalone: true });
  c2.trackSessionStart();
  assert.equal(replacedUrl, '/yukis-gewittersimulator/');
  assert.deepEqual(sent.map((x) => x.body), [
    { event: 'pwa_open', platform: 'ios' },
    { event: 'install', platform: 'ios' },
  ]);

  // 3. Second standalone PWA session -> only pwa_open, no duplicate install
  sent.length = 0;
  const c3 = makeClient({ standalone: true });
  c3.trackSessionStart();
  c3.trackInstall(); // already counted
  assert.deepEqual(sent.map((x) => x.body), [
    { event: 'pwa_open', platform: 'ios' },
  ]);
});

test('worker records hits and serves authenticated JSON + HTML stats dashboard', async () => {
  const DB = makeMockD1();
  const env = {
    DB,
    STATS_TOKEN: 'super-secret-token',
    ALLOWED_ORIGIN: 'https://lothomax-bit.github.io',
  };
  const now = new Date('2026-12-11T22:00:00Z');

  // CORS preflight
  const preflight = await handleRequest(
    new Request('https://stats.example/hit', {
      method: 'OPTIONS',
      headers: { Origin: 'https://lothomax-bit.github.io' },
    }),
    env,
    now,
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://lothomax-bit.github.io');

  // Invalid event rejected
  const bad = await handleRequest(
    new Request('https://stats.example/hit', {
      method: 'POST',
      body: JSON.stringify({ event: 'bogus', platform: 'ios' }),
    }),
    env,
    now,
  );
  assert.equal(bad.status, 400);

  // Valid hits
  for (const payload of [
    { event: 'visit', platform: 'android' },
    { event: 'install', platform: 'android' },
    { event: 'pwa_open', platform: 'ios' },
    { event: 'play', platform: 'ios' },
    { event: 'play', platform: 'ios' },
  ]) {
    const res = await handleRequest(
      new Request('https://stats.example/hit', {
        method: 'POST',
        headers: { Origin: 'https://lothomax-bit.github.io' },
        body: JSON.stringify(payload),
      }),
      env,
      now,
    );
    assert.equal(res.status, 204);
  }

  // Unauthorized stats request rejected
  const unauth = await handleRequest(new Request('https://stats.example/stats?token=wrong'), env, now);
  assert.equal(unauth.status, 401);

  // Authorized JSON stats
  const jsonRes = await handleRequest(
    new Request('https://stats.example/stats?format=json', {
      headers: { Authorization: 'Bearer super-secret-token' },
    }),
    env,
    now,
  );
  assert.equal(jsonRes.status, 200);
  const data = await jsonRes.json();
  assert.deepEqual(data.totals, { visit: 1, pwa_open: 1, install: 1, play: 2 });
  assert.equal(data.byPlatform.ios.play, 2);
  assert.equal(data.byPlatform.android.install, 1);
  assert.equal(data.daily.length, 1);
  assert.equal(data.daily[0].day, '2026-12-11');

  // Authorized HTML dashboard
  const htmlRes = await handleRequest(
    new Request('https://stats.example/stats?token=super-secret-token'),
    env,
    now,
  );
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /Yukis Gewittersimulator – Statistik/);
  assert.match(html, /2026-12-11/);
});
