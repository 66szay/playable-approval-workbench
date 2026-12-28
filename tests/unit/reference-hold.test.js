import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createBridge } from '../../src/host/bridge.js';
import { holdPlayable } from '../../src/host/reference-hold.js';
import { installPlayableClock } from '../../src/runtime/clock.js';

test('reference holds survive a late iframe load and only release their original game', () => {
  const messages = [];
  const makeFrame = () =>
    Object.assign(new EventTarget(), { contentWindow: { postMessage: (m) => messages.push(m) } });
  let frame = makeFrame(),
    session = 'first',
    views = 0;
  const timeline = {
    holdPlayback() {
      views++;
      return () => views--;
    },
  };
  const bridge = createBridge({ frame: () => frame, session: () => session });
  const release = holdPlayable(bridge, timeline);
  assert.equal(views, 1);
  frame.dispatchEvent(new Event('load'));
  release();
  release();
  frame.dispatchEvent(new Event('load'));
  assert.equal(views, 0);
  assert.deepEqual(
    messages.map((m) => m.payload.held),
    [true, true, false],
  );
  assert(messages.every((m) => m.type === 'referenceHold' && m.payload.id === messages[0].payload.id));
  const old = holdPlayable(bridge, timeline);
  frame = makeFrame();
  old();
  const next = holdPlayable(bridge, timeline);
  session = 'second';
  next();
  assert.deepEqual(
    messages.slice(3).map((m) => m.payload.held),
    [true, true],
  );
  assert.equal(views, 0);
});

function simulation() {
  const modes = [],
    timers = new Map(),
    animationFrames = new Set();
  let now = 0;
  class Media extends EventTarget {
    paused = true;
    async play() {
      this.paused = false;
    }
    pause() {
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  }
  const env = {
    HTMLMediaElement: Media,
    document: Object.assign(new EventTarget(), { querySelectorAll: () => [] }),
    setTimeout: (fn, delay) => {
      timers.set(fn, delay);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
    requestAnimationFrame: (fn) => {
      animationFrames.add(fn);
      return fn;
    },
    cancelAnimationFrame: (fn) => animationFrames.delete(fn),
    performance: { now: () => now },
    onPause: (paused) => modes.push(paused),
  };
  const clock = runInNewContext(
    'globalThis.window = globalThis; (' + installPlayableClock + ')({ onPause })',
    env,
  );
  const hold = (held, id = 'library') => clock.referenceHold({ id, held });
  return { env, clock, hold, modes, timers, animationFrames, advance: (ms) => (now += ms) };
}

test('reading references holds the live game without recording pause events or accumulating elapsed time', async () => {
  const { env, clock, hold, modes, timers, animationFrames, advance } = simulation();
  const audio = new env.HTMLMediaElement();
  await audio.play();
  env.setTimeout(() => {}, 250);
  env.requestAnimationFrame(() => {});
  advance(50);
  const date = env.Date.now();
  hold(true);
  hold(true);
  hold(true, 'second');
  hold(false);
  advance(5000);
  assert.equal(clock.referenceHeld, true);
  assert.equal(clock.paused, false);
  assert.equal(clock.gameTime(), 50);
  assert.equal(env.Date.now(), date);
  assert.equal(timers.size + animationFrames.size, 0);
  assert.equal(audio.paused, true);
  hold(false, 'second');
  advance(10);
  assert.equal(clock.gameTime(), 60);
  assert.equal(env.Date.now(), date + 10);
  assert.deepEqual([...timers.values()], [200]);
  assert.equal(animationFrames.size, 1);
  assert.equal(audio.paused, false);
  assert.deepEqual(modes, []);
});

test('closing a reference preserves a prior pause and honors a mode transition while open', () => {
  const { clock, hold, modes, advance } = simulation();
  advance(25);
  clock.setPaused(true);
  hold(true);
  advance(4000);
  hold(false);
  advance(50);
  assert.equal(clock.paused, true);
  assert.equal(clock.gameTime(), 25);
  hold(true);
  clock.setPaused(false);
  advance(1000);
  assert.equal(clock.gameTime(), 25);
  hold(false);
  advance(10);
  assert.equal(clock.gameTime(), 35);
  assert.deepEqual(modes, [true, false]);
});
