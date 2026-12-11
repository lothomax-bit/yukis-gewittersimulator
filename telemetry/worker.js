/**
 * Self-hosted, privacy-first telemetry worker for Yukis Gewittersimulator.
 * Runs on Cloudflare Workers + D1 (SQLite) Free Tier.
 *
 * Stores ONLY anonymous aggregate counts per (day, event, platform).
 * No cookies, no IP addresses, no user IDs, no user-agent strings.
 *
 * Routes:
 *   POST /hit    -> increments counter for { event, platform }
 *   GET  /stats  -> HTML dashboard (or JSON with ?format=json), protected by STATS_TOKEN
 *   GET  /health -> 200 OK
 */

export const VALID_EVENTS = new Set(['visit', 'pwa_open', 'install', 'play']);
export const VALID_PLATFORMS = new Set(['ios', 'android', 'desktop', 'other']);
const MAX_BODY_BYTES = 512;

function isAllowedOrigin(origin, allowedOrigin) {
  if (!origin) return false;
  if (allowedOrigin && origin === allowedOrigin) return true;
  if (origin === 'https://lothomax-bit.github.io') return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return false;
}

function corsHeaders(origin, allowedOrigin) {
  const allow = isAllowedOrigin(origin, allowedOrigin) ? origin : (allowedOrigin || 'https://lothomax-bit.github.io');
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function extractToken(request, url) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return url.searchParams.get('token') || '';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderDashboardHtml(summary) {
  const { totals, byPlatform, daily } = summary;
  const cards = [
    { label: 'App-Installationen', value: totals.install, hint: 'Android/Desktop + 1. iOS-App-Start' },
    { label: 'App-Starts (PWA)', value: totals.pwa_open, hint: 'Vom Startbildschirm geöffnet' },
    { label: 'Browser-Besuche', value: totals.visit, hint: 'Im normalen Browser geöffnet' },
    { label: 'Wiedergaben (Play)', value: totals.play, hint: 'Sitzungen mit gestarteter Audio-Engine' },
  ];

  const platformOrder = [
    ['ios', 'iOS / iPadOS'],
    ['android', 'Android'],
    ['desktop', 'Desktop'],
    ['other', 'Sonstige'],
  ];

  const platformRows = platformOrder.map(([key, label]) => {
    const p = byPlatform[key] || { install: 0, pwa_open: 0, visit: 0, play: 0 };
    return `<tr>
      <td>${escapeHtml(label)}</td>
      <td class="num">${p.install}</td>
      <td class="num">${p.pwa_open}</td>
      <td class="num">${p.visit}</td>
      <td class="num">${p.play}</td>
    </tr>`;
  }).join('');

  const dailyRows = daily.length
    ? daily.map((d) => `<tr>
        <td>${escapeHtml(d.day)}</td>
        <td class="num">${d.install}</td>
        <td class="num">${d.pwa_open}</td>
        <td class="num">${d.visit}</td>
        <td class="num">${d.play}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" class="muted">Noch keine Daten vorhanden.</td></tr>';

  return `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Yukis Gewittersimulator – Statistik</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 24px 16px 48px;
      font-family: system-ui, -apple-system, sans-serif;
      background: #0b1020; color: #e8edf7;
      line-height: 1.5;
    }
    main { max-width: 820px; margin: 0 auto; }
    h1 { font-size: 1.5rem; margin: 0 0 4px; }
    .sub { color: #8b9bb8; margin: 0 0 24px; font-size: 0.92rem; }
    .grid {
      display: grid; gap: 12px;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      margin-bottom: 28px;
    }
    .card {
      background: #131b33; border: 1px solid #222f54;
      border-radius: 14px; padding: 16px;
    }
    .card__val { font-size: 2rem; font-weight: 700; font-variant-numeric: tabular-nums; }
    .card__label { font-size: 0.9rem; color: #b7c4de; margin-top: 2px; }
    .card__hint { font-size: 0.76rem; color: #7989a8; margin-top: 4px; }
    h2 { font-size: 1.05rem; margin: 24px 0 10px; color: #c7d4ec; }
    .table-wrap {
      background: #131b33; border: 1px solid #222f54;
      border-radius: 14px; overflow-x: auto;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
    th, td { padding: 10px 14px; border-bottom: 1px solid #1e2a4a; text-align: left; }
    tr:last-child td { border-bottom: none; }
    th { color: #8b9bb8; font-weight: 600; font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    .muted { color: #7989a8; text-align: center; padding: 20px; }
  </style>
</head>
<body>
  <main>
    <h1>Yukis Gewittersimulator – Statistik</h1>
    <p class="sub">Anonyme Zähler ohne Cookies, ohne Nutzer-IDs, ohne IP-Speicherung.</p>

    <section class="grid">
      ${cards.map((c) => `<article class="card">
        <div class="card__val">${c.value}</div>
        <div class="card__label">${escapeHtml(c.label)}</div>
        <div class="card__hint">${escapeHtml(c.hint)}</div>
      </article>`).join('')}
    </section>

    <h2>Nach Plattform (gesamt)</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Plattform</th><th class="num">Install</th><th class="num">App-Start</th><th class="num">Browser</th><th class="num">Play</th></tr>
        </thead>
        <tbody>${platformRows}</tbody>
      </table>
    </div>

    <h2>Letzte 30 Tage (UTC)</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Datum</th><th class="num">Install</th><th class="num">App-Start</th><th class="num">Browser</th><th class="num">Play</th></tr>
        </thead>
        <tbody>${dailyRows}</tbody>
      </table>
    </div>
  </main>
</body>
</html>`;
}

async function handleHit(request, env, now = new Date()) {
  const origin = request.headers.get('Origin') || '';
  const headers = corsHeaders(origin, env.ALLOWED_ORIGIN);

  const raw = await request.text();
  if (!raw || raw.length > MAX_BODY_BYTES) {
    return new Response('Bad Request', { status: 400, headers });
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response('Invalid JSON', { status: 400, headers });
  }

  const event = payload?.event;
  const platform = VALID_PLATFORMS.has(payload?.platform) ? payload.platform : 'other';

  if (!VALID_EVENTS.has(event)) {
    return new Response('Invalid event', { status: 400, headers });
  }

  const day = now.toISOString().slice(0, 10);
  await env.DB.prepare(
    `INSERT INTO daily_stats (day, event, platform, count)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(day, event, platform) DO UPDATE SET count = count + 1`,
  ).bind(day, event, platform).run();

  return new Response(null, { status: 204, headers });
}

async function handleStats(request, env, url) {
  if (!env.STATS_TOKEN) {
    return new Response('STATS_TOKEN is not configured', { status: 503 });
  }
  const token = extractToken(request, url);
  if (!constantTimeEqual(token, env.STATS_TOKEN)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const totalsRes = await env.DB.prepare(
    'SELECT event, platform, SUM(count) AS total FROM daily_stats GROUP BY event, platform',
  ).all();

  const dailyRes = await env.DB.prepare(
    `SELECT day, event, SUM(count) AS total
     FROM daily_stats
     WHERE day >= date('now', '-29 days')
     GROUP BY day, event
     ORDER BY day DESC`,
  ).all();

  const totals = { visit: 0, pwa_open: 0, install: 0, play: 0 };
  const byPlatform = {};

  for (const row of totalsRes.results || []) {
    const n = Number(row.total) || 0;
    if (row.event in totals) totals[row.event] += n;
    if (!byPlatform[row.platform]) {
      byPlatform[row.platform] = { visit: 0, pwa_open: 0, install: 0, play: 0 };
    }
    if (row.event in byPlatform[row.platform]) {
      byPlatform[row.platform][row.event] += n;
    }
  }

  const dailyMap = new Map();
  for (const row of dailyRes.results || []) {
    if (!dailyMap.has(row.day)) {
      dailyMap.set(row.day, { day: row.day, visit: 0, pwa_open: 0, install: 0, play: 0 });
    }
    const entry = dailyMap.get(row.day);
    if (row.event in entry) entry[row.event] += Number(row.total) || 0;
  }

  const summary = {
    totals,
    byPlatform,
    daily: [...dailyMap.values()],
  };

  if (url.searchParams.get('format') === 'json') {
    return new Response(JSON.stringify(summary, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }

  return new Response(renderDashboardHtml(summary), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function handleRequest(request, env, now = new Date()) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(origin, env.ALLOWED_ORIGIN) });
  }

  if (url.pathname === '/hit' && request.method === 'POST') {
    return handleHit(request, env, now);
  }

  if (url.pathname === '/stats' && request.method === 'GET') {
    return handleStats(request, env, url);
  }

  if (url.pathname === '/health' && request.method === 'GET') {
    return new Response('ok', { status: 200 });
  }

  return new Response('Not Found', { status: 404 });
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
