import { AudioEngine } from './audio/engine.js';
import { SleepTimer, formatRemaining } from './timer.js';
import { LAYERS, PRESETS, SURFACES, loadState, saveState, applyPreset } from './state.js';
import { createTelemetry, TELEMETRY_ENDPOINT } from './telemetry.js';

const $ = (sel, root = document) => root.querySelector(sel);

let state = loadState();
const engine = new AudioEngine($('#audio-out'));
const timer = new SleepTimer();
const telemetry = createTelemetry({ endpoint: TELEMETRY_ENDPOINT });
let activeTimerMinutes = 0;

/* Expose for debugging / automated checks */
window.__gewitter = { engine, timer, telemetry, get state() { return state; } };

/* ---------- Rendering ---------- */

const ui = { layers: {} };

function setRangeFill(input) {
  const pct = ((input.value - input.min) / (input.max - input.min)) * 100;
  input.style.setProperty('--pct', `${pct}%`);
}

function renderLayers() {
  const grid = $('#layer-grid');
  const tpl = $('#layer-template');
  for (const def of LAYERS) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    node.id = `layer-${def.id}`;
    $('.layer__icon', node).innerHTML = def.icon;
    $('.layer__name', node).textContent = def.name;
    $('.layer__name', node).id = `layer-${def.id}-name`;
    $('.layer__desc', node).textContent = def.desc;

    const toggle = $('.switch__input', node);
    toggle.id = `layer-${def.id}-enabled`;
    toggle.setAttribute('aria-labelledby', `layer-${def.id}-name`);

    const [intLabel, volLabel] = node.querySelectorAll('.slider__label');
    const intensity = $('.range--intensity', node);
    const volume = $('.range--volume', node);
    intensity.id = `layer-${def.id}-intensity`;
    volume.id = `layer-${def.id}-volume`;
    intLabel.htmlFor = intensity.id;
    volLabel.htmlFor = volume.id;
    intensity.setAttribute('aria-label', `${def.name} Intensität`);
    volume.setAttribute('aria-label', `${def.name} Lautstärke`);

    const intOut = $('.value--intensity', node);
    const volOut = $('.value--volume', node);

    toggle.addEventListener('change', () => updateLayer(def.id, { enabled: toggle.checked }));
    intensity.addEventListener('input', () => updateLayer(def.id, { intensity: intensity.value / 100 }));
    volume.addEventListener('input', () => updateLayer(def.id, { volume: volume.value / 100 }));

    let surfaceBtns = null;
    if (def.id === 'drops') surfaceBtns = renderSurfacePicker(node, def);

    ui.layers[def.id] = { node, toggle, intensity, volume, intOut, volOut, surfaceBtns };
    grid.append(node);
  }
}

/** Segmented control to choose what the drops fall on. */
function renderSurfacePicker(node, def) {
  const wrap = document.createElement('div');
  wrap.className = 'segmented';
  wrap.setAttribute('role', 'radiogroup');
  wrap.setAttribute('aria-label', `${def.name}: Oberfläche`);
  const btns = {};
  for (const sf of SURFACES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'segmented__btn';
    b.id = `layer-${def.id}-surface-${sf.id}`;
    b.setAttribute('role', 'radio');
    b.textContent = sf.name;
    b.addEventListener('click', () => updateLayer(def.id, { surface: sf.id }));
    wrap.append(b);
    btns[sf.id] = b;
  }
  $('.layer__body', node).prepend(wrap);
  return btns;
}

function renderPresets() {
  const list = $('#preset-list');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.id = `preset-${p.id}`;
    b.textContent = p.name;
    b.addEventListener('click', () => {
      state = applyPreset(state, p.id);
      for (const [id, s] of Object.entries(state.layers)) engine.setLayer(id, s);
      engine.setMaster(state.master);
      persist();
      syncUI();
    });
    list.append(b);
  }
}

function intensityWord(v) {
  if (v < 0.2) return 'sanft';
  if (v < 0.45) return 'leicht';
  if (v < 0.7) return 'mittel';
  if (v < 0.88) return 'stark';
  return 'heftig';
}

/** Reflect `state` in all controls. */
function syncUI() {
  for (const { id } of LAYERS) {
    const s = state.layers[id];
    const l = ui.layers[id];
    l.node.classList.toggle('is-on', s.enabled);
    l.toggle.checked = s.enabled;
    l.intensity.value = Math.round(s.intensity * 100);
    l.volume.value = Math.round(s.volume * 100);
    l.intOut.textContent = intensityWord(s.intensity);
    l.volOut.textContent = Math.round(s.volume * 100);
    setRangeFill(l.intensity);
    setRangeFill(l.volume);
    if (l.surfaceBtns) {
      for (const [sid, b] of Object.entries(l.surfaceBtns)) b.setAttribute('aria-checked', String(s.surface === sid));
    }
  }
  const mv = $('#master-volume');
  mv.value = Math.round(state.master * 100);
  $('#master-volume-value').textContent = mv.value;
  setRangeFill(mv);

  for (const p of PRESETS) $(`#preset-${p.id}`).setAttribute('aria-pressed', String(state.preset === p.id));

  const tc = $('#timer-custom');
  tc.value = state.timerMinutes;
  $('#timer-custom-value').textContent = formatMinutes(state.timerMinutes);
  setRangeFill(tc);
}

function formatMinutes(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/* ---------- State updates ---------- */

let saveTimeout;
function persist() {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => saveState(state), 250);
}

function updateLayer(id, patch) {
  state.layers[id] = { ...state.layers[id], ...patch };
  state.preset = null; // manual change → no preset highlighted
  engine.setLayer(id, patch);
  persist();
  syncUI();
}

/* ---------- Playback ---------- */

const playBtn = $('#play-toggle');
const statusEl = $('#status-text');

function setStatus(text) { statusEl.textContent = text; }

function anyLayerOn() { return Object.values(state.layers).some((l) => l.enabled); }

async function play() {
  if (!anyLayerOn()) setStatus('Tipp: Schalte mindestens eine Klangebene ein.');
  await engine.play();
  telemetry.trackPlay();
  reflectPlaying();
}

async function pause({ keepTimer = false } = {}) {
  if (!keepTimer) setTimer(0, { silent: true });
  const p = engine.pause();
  reflectPlaying();
  await p;
}

function reflectPlaying() {
  const on = engine.isPlaying;
  playBtn.setAttribute('aria-pressed', String(on));
  playBtn.setAttribute('aria-label', on ? 'Pausieren' : 'Abspielen');
  document.body.classList.toggle('is-playing', on);
  if (on && anyLayerOn()) setStatus(timer.active ? 'Läuft – Timer aktiv' : 'Läuft');
  else if (!on && statusEl.dataset.ended !== '1') setStatus('Pausiert');
  statusEl.dataset.ended = '';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}

playBtn.addEventListener('click', () => (engine.isPlaying ? pause() : play()));

$('#master-volume').addEventListener('input', (e) => {
  state.master = e.target.value / 100;
  engine.setMaster(state.master);
  persist();
  syncUI();
});

document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('input, button')) {
    e.preventDefault();
    playBtn.click();
  }
});

/* ---------- Sleep timer ---------- */

const RING_LEN = 2 * Math.PI * 56;
const ringEl = $('#timer-ring-progress');
const remainingEl = $('#timer-remaining');

function setTimer(minutes, { silent = false } = {}) {
  activeTimerMinutes = minutes;
  if (minutes > 0) {
    timer.start(minutes);
    engine.cancelFade();
    if (!engine.isPlaying) play();
    else if (!silent) setStatus('Läuft – Timer aktiv');
  } else {
    timer.cancel();
    engine.cancelFade();
    if (engine.isPlaying && !silent) setStatus('Läuft');
  }
  updateTimerUI();
}

function updateTimerUI() {
  const now = Date.now();
  for (const b of document.querySelectorAll('#timer-chips .chip')) {
    const m = Number(b.dataset.minutes);
    b.setAttribute('aria-pressed', String(m === activeTimerMinutes || (m === 0 && !timer.active)));
  }
  if (timer.active) {
    remainingEl.textContent = formatRemaining(timer.remainingMs(now));
    remainingEl.classList.add('is-active');
    ringEl.classList.add('is-active');
    ringEl.style.strokeDashoffset = String(RING_LEN * (1 - timer.fractionLeft(now)));
  } else {
    remainingEl.textContent = 'Aus';
    remainingEl.classList.remove('is-active');
    ringEl.classList.remove('is-active');
    ringEl.style.strokeDashoffset = String(RING_LEN);
  }
}

function timerLoop() {
  if (timer.active) {
    const phase = timer.phase();
    if (phase === 'fading' && !engine.fading && engine.isPlaying) {
      engine.fadeOut(timer.remainingMs() / 1000);
      setStatus('Wird sanft ausgeblendet …');
    } else if (phase === 'done') {
      timer.cancel();
      activeTimerMinutes = 0;
      statusEl.dataset.ended = '1';
      setStatus('Gute Nacht – Timer abgelaufen');
      engine.pause(0.3).then(reflectPlaying);
    }
  }
  updateTimerUI();
}

for (const b of document.querySelectorAll('#timer-chips .chip')) {
  b.addEventListener('click', () => setTimer(Number(b.dataset.minutes)));
}

$('#timer-custom').addEventListener('input', (e) => {
  state.timerMinutes = Number(e.target.value);
  persist();
  syncUI();
});
$('#timer-custom-start').addEventListener('click', () => setTimer(state.timerMinutes));

setInterval(timerLoop, 1000);
document.addEventListener('visibilitychange', timerLoop);

/* ---------- Media Session (lock screen controls) ---------- */

if ('mediaSession' in navigator) {
  navigator.mediaSession.metadata = new MediaMetadata({
    title: 'Gewitter zum Einschlafen',
    artist: 'Yukis Gewittersimulator',
    artwork: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
  navigator.mediaSession.setActionHandler('play', () => play());
  navigator.mediaSession.setActionHandler('pause', () => pause());
  try { navigator.mediaSession.setActionHandler('stop', () => pause()); } catch { /* unsupported */ }
}

/* ---------- Init ---------- */

renderLayers();
renderPresets();
// Pre-load settings into the engine (applied when the AudioContext starts)
engine.settings.master = state.master;
for (const [id, s] of Object.entries(state.layers)) engine.settings.layers[id] = { ...s };
syncUI();
updateTimerUI();
telemetry.trackSessionStart();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

/* ---------- PWA Install (One-Click Android/Desktop + iOS hint) ---------- */

(() => {
  const wrap = $('#install-wrap');
  const btn = $('#install-btn');
  const hint = $('#install-hint');
  if (!wrap || !btn || !hint) return;

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (isStandalone) return;

  let deferredPrompt = null;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (isIOS) {
    wrap.hidden = false;
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    hint.hidden = true;
    wrap.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    wrap.hidden = true;
    telemetry.trackInstall();
  });

  btn.addEventListener('click', async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      deferredPrompt = null;
      if (outcome === 'accepted') wrap.hidden = true;
    } else if (isIOS) {
      hint.textContent = 'Tippe unten in Safari auf Teilen (□↑) und dann auf „Zum Home-Bildschirm“.';
      hint.hidden = !hint.hidden;
    }
  });
})();
