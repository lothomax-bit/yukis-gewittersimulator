import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SleepTimer, formatRemaining } from '../js/timer.js';

const MIN = 60_000;

test('idle by default', () => {
  const t = new SleepTimer();
  assert.equal(t.phase(0), 'idle');
  assert.equal(t.remainingMs(0), 0);
});

test('running → fading in last 60 s → done', () => {
  const t = new SleepTimer();
  t.start(30, 0);
  assert.equal(t.phase(0), 'running');
  assert.equal(t.phase(29 * MIN - 1), 'running');
  assert.equal(t.phase(29 * MIN + 1), 'fading');
  assert.equal(t.phase(30 * MIN), 'done');
  assert.equal(t.remainingMs(10 * MIN), 20 * MIN);
});

test('fraction left for progress ring', () => {
  const t = new SleepTimer();
  t.start(10, 0);
  assert.equal(t.fractionLeft(0), 1);
  assert.equal(t.fractionLeft(5 * MIN), 0.5);
});

test('short timers fade for at most half their length', () => {
  const t = new SleepTimer();
  t.start(1, 0); // 60 s
  assert.equal(t.fadeSeconds(), 30);
  assert.equal(t.phase(29_000), 'running');
  assert.equal(t.phase(31_000), 'fading');
});

test('extend adds time, restarting a fade', () => {
  const t = new SleepTimer();
  t.start(15, 0);
  const now = 14.5 * MIN;
  assert.equal(t.phase(now), 'fading');
  t.extend(15, now);
  assert.equal(t.phase(now), 'running');
  assert.equal(t.remainingMs(now), 15.5 * MIN);
});

test('cancel and invalid durations', () => {
  const t = new SleepTimer();
  t.start(10, 0);
  t.cancel();
  assert.equal(t.phase(0), 'idle');
  t.start(0, 0);
  assert.equal(t.active, false);
  t.start(-5, 0);
  assert.equal(t.active, false);
});

test('formatRemaining', () => {
  assert.equal(formatRemaining(0), '0:00');
  assert.equal(formatRemaining(61_000), '1:01');
  assert.equal(formatRemaining(30 * MIN), '30:00');
  assert.equal(formatRemaining(90 * MIN + 5_000), '1:30:05');
  assert.equal(formatRemaining(1_200), '0:02'); // rounds up
});
