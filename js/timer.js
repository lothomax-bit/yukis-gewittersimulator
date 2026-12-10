/**
 * Sleep timer – pure logic, no DOM or audio. Time is injected (ms) so it
 * can be unit-tested and stays correct even when the tab is throttled.
 *
 * Phases: 'idle' → 'running' → 'fading' (last fadeSeconds) → 'done'
 */
export const DEFAULT_FADE_SECONDS = 60;

export class SleepTimer {
  constructor({ fadeSeconds = DEFAULT_FADE_SECONDS } = {}) {
    this.maxFade = fadeSeconds;
    this.endAt = null;
    this.startedAt = null;
  }

  get active() { return this.endAt !== null; }

  /** @param {number} minutes @param {number} now  epoch ms */
  start(minutes, now = Date.now()) {
    if (!(minutes > 0)) { this.cancel(); return; }
    this.startedAt = now;
    this.endAt = now + minutes * 60_000;
  }

  /** Add minutes to a running timer (or start one). */
  extend(minutes, now = Date.now()) {
    if (!this.active) return this.start(minutes, now);
    this.endAt = Math.max(this.endAt, now) + minutes * 60_000;
  }

  cancel() {
    this.endAt = null;
    this.startedAt = null;
  }

  /** Fade length: 60 s, but never more than half of a very short timer. */
  fadeSeconds() {
    if (!this.active) return this.maxFade;
    const totalSec = (this.endAt - this.startedAt) / 1000;
    return Math.min(this.maxFade, totalSec / 2);
  }

  remainingMs(now = Date.now()) {
    return this.active ? Math.max(0, this.endAt - now) : 0;
  }

  /** 0..1 fraction of time left (for the progress ring). */
  fractionLeft(now = Date.now()) {
    if (!this.active) return 0;
    return this.remainingMs(now) / (this.endAt - this.startedAt);
  }

  phase(now = Date.now()) {
    if (!this.active) return 'idle';
    const left = this.remainingMs(now);
    if (left <= 0) return 'done';
    if (left <= this.fadeSeconds() * 1000) return 'fading';
    return 'running';
  }
}

/** "1:05:09" / "24:03" */
export function formatRemaining(ms) {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
