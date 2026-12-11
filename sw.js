/* Service worker: cache-first for the app shell → fully usable offline. */
const CACHE = 'gewitter-v11';
const ASSETS = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/fonts.css',
  'css/index.css',
  'fonts/inter.woff2',
  'fonts/fraunces.woff2',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/app.js',
  'js/state.js',
  'js/timer.js',
  'js/telemetry.js',
  'js/audio/engine.js',
  'js/audio/thunder-worker.js',
  'js/audio/worklet/storm-processor.js',
  'js/audio/layers/layer.js',
  'js/audio/layers/worklet-layer.js',
  'js/audio/layers/thunder.js',
  'js/audio/layers/drops.js',
  'js/dsp/util.js',
  'js/dsp/reverb.js',
  'js/dsp/rain.js',
  'js/dsp/wind.js',
  'js/dsp/drops.js',
  'js/dsp/thunder.js',
  'assets/audio/thunder-1.mp3',
  'assets/audio/thunder-2.mp3',
  'assets/audio/thunder-3.mp3',
  'assets/audio/thunder-4.mp3',
  'assets/audio/thunder-5.mp3',
  'assets/audio/drops-glass.mp3',
  'assets/audio/drops-metal.mp3',
  'assets/audio/drops-tarp.mp3',
  'assets/audio/drops-puddle.mp3',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok && new URL(e.request.url).origin === location.origin) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return res;
    })),
  );
});
