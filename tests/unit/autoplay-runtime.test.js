import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutoplay } from '../../src/runtime/autoplay.js';
import { createInputPlayer, observeInputs } from '../../src/runtime/replay-input.js';
import { createReplayRuntime } from '../../src/runtime/replay.js';

function sandbox(t) {
  const listeners = new Map();
  const events = [],
    trace = [],
    statuses = [];
  const timers = new Set();
  let now = 0;
  class Synthetic {
    constructor(type, init) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  class Element {
    textContent = '';
    isConnected = true;
    getBoundingClientRect() {
      return { left: 10, top: 40, right: 50, bottom: 80 };
    }
    contains(node) {
      return this === node;
    }
    closest() {
      return null;
    }
    setPointerCapture() {
      throw Error('no physical pointer');
    }
    dispatchEvent(event) {
      event.target = this;
      events.push(event);
      for (const listener of listeners.get(event.type) || []) listener(event);
      if (event.type === 'pointerdown') this.setPointerCapture(event.pointerId);
      return true;
    }
  }
  const node = new Element();
  const globals = {
    Element,
    PointerEvent: Synthetic,
    MouseEvent: Synthetic,
    KeyboardEvent: Synthetic,
    TouchEvent: Synthetic,
    Touch: class {
      constructor(init) {
        Object.assign(this, init);
      }
    },
    scrollX: 0,
    scrollY: 0,
    innerWidth: 400,
    innerHeight: 800,
    document: {
      body: node,
      querySelector: (s) => (s === '#missing' ? null : node),
      elementFromPoint: () => node,
    },
    window: {
      setTimeout,
      screenX: 5,
      screenY: 10,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  const clock = { gameTime: () => now };
  const auto = createAutoplay({
    clock,
    send(type, p) {
      assert.equal(type, 'autoplayStatus');
      statuses.push(p);
    },
    repeat(fn) {
      timers.add(fn);
      return fn;
    },
    cancelRepeat: (fn) => timers.delete(fn),
  });
  observeInputs(
    (e) => trace.push(e),
    () => true,
    assert.fail,
  );
  function tick(ms = 0) {
    if (!clock.paused && !clock.referenceHeld) now += ms;
    for (const fn of timers) fn();
  }
  return { node, events, trace, statuses, clock, auto, tick, timers };
}

test('waits on game time, reads the live goal and records only driver input in the rewind trace', (t) => {
  const { node, events, trace, statuses, clock, auto, tick, timers } = sandbox(t);
  auto.start({
    steps: [
      { action: 'wait', ms: 40 },
      { action: 'tap', target: '#button' },
      { action: 'waitFor', target: '#score', text: '10' },
    ],
  });
  clock.referenceHeld = true;
  tick(500);
  assert.equal(statuses.length, 1);
  clock.referenceHeld = false;
  tick(40);
  tick();
  assert.equal(events[0].clientX, 30);
  assert.equal(events[0].clientY, 60);
  clock.paused = true;
  tick(1000);
  assert.equal(events.at(-1).type, 'mousedown');
  clock.paused = false;
  tick(80);
  tick(5);
  node.dispatchEvent({ type: 'click' });
  assert.deepEqual(
    trace.map((row) => row.type),
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'],
  );
  assert.equal(statuses.at(-1).state, 'running');
  node.textContent = 'score 10';
  tick();
  assert.deepEqual(
    statuses.map((s) => s.index),
    [0, 1, 2, 2],
  );
  assert.equal(statuses.at(-1).state, 'done');
  assert.equal(timers.size, 0);
});

test('custom scene targets wait until visible and hit-testable, then use the current projection', (t) => {
  const { events, statuses, auto, tick } = sandbox(t);
  const item = { visible: false, bounds: { x: 20, y: 25, w: 60, h: 70 } };
  window.playableReviewScene = { inspect: () => item, pick: () => 'cover' };
  auto.start({ steps: [{ action: 'tap', target: '@tile2', duration: 0 }] });
  tick();
  item.visible = true;
  tick();
  assert.equal(events.length, 0);
  item.bounds.x = 100;
  window.playableReviewScene.pick = () => 'tile2';
  tick();
  assert.equal(events[0].clientX, 130);
  assert.equal(events[0].clientY, 60);
  assert.equal(statuses.at(-1).state, 'done');
});

test('live runs re-read the board after takeover, respect transitions and never repeat a stalled action', (t) => {
  const { auto, tick, events, statuses } = sandbox(t);
  let board = { stage: 'walk', position: [8, 5], completed: ['end'] };
  window.__WB_AUTOPLAY_STATE__ = () => board;
  const plan = {
    steps: [
      { checkpoint: { stage: 'walk', point: 'start', position: [0, 0] }, action: 'tap', target: '#start' },
      { checkpoint: { stage: 'walk', point: 'near', position: [7, 5] }, action: 'key', code: 'KeyD' },
      { checkpoint: { stage: 'walk', point: 'end', position: [8, 5] }, action: 'key', code: 'KeyX' },
      {
        checkpoint: { stage: 'shop', point: 'buy' },
        action: 'tap',
        target: '$buy',
        duration: 0,
        timeout: 100,
      },
    ],
  };
  auto.start(plan, true);
  tick();
  assert.equal(events.at(-1).code, 'KeyD');
  auto.stop();
  assert.equal(events.at(-1).type, 'keyup');
  board = { busy: true };
  auto.start(plan, true);
  tick(100);
  assert.equal(events.length, 2);
  board = { stage: 'shop', point: 'buy', targets: { buy: '#shop' } };
  tick(5);
  tick(20);
  tick(90);
  assert.equal(events.filter((e) => e.type === 'click').length, 1);
  assert.equal(statuses.at(-1).state, 'error');
  assert.match(statuses.at(-1).message, /进度未更新/);
  board = { done: true };
  auto.start(plan, true);
  tick();
  assert.equal(statuses.at(-1).state, 'done');
  assert.equal(events.filter((e) => e.type === 'click').length, 1);
});

test('advancing a checkpoint during a wait skips the obsolete tail', (t) => {
  const { auto, tick, events, statuses } = sandbox(t);
  let board = { stage: 'cook', point: 'oven' };
  window.__WB_AUTOPLAY_STATE__ = () => board;
  auto.start(
    {
      steps: [
        { checkpoint: { stage: 'cook', point: 'oven' }, action: 'wait', ms: 700 },
        { action: 'key', code: 'KeyA' },
        { checkpoint: { stage: 'serve', point: 'table' }, action: 'key', code: 'KeyB', duration: 0 },
      ],
    },
    true,
  );
  tick();
  board = { stage: 'serve', point: 'table' };
  tick(100);
  assert.deepEqual(
    events.map((e) => e.code),
    ['KeyB', 'KeyB'],
  );
  board = { done: true };
  tick();
  assert.equal(statuses.at(-1).state, 'done');
});

test('normalized drags interpolate, pointer capture is scoped and human takeover cancels before input', (t) => {
  const { node, trace, statuses, auto, tick } = sandbox(t);
  const original = node.setPointerCapture;
  auto.start({ steps: [{ action: 'drag', from: [0, 0], to: [0.8, 0.9], duration: 200 }] });
  tick();
  tick(100);
  assert.deepEqual(trace.at(-1).p, [160, 360, 165, 370]);
  node.dispatchEvent({ type: 'mousedown', isTrusted: true });
  tick(100);
  assert.equal(statuses.at(-1).state, 'stopped');
  assert.deepEqual(
    trace.slice(-3).map((e) => e.type),
    ['pointercancel', 'mouseup', 'mousedown'],
  );
  assert.equal(node.setPointerCapture, original);
});

test('touch, pointer and keyboard steps release without generating extra mouse clicks', (t) => {
  const { trace, auto, tick, timers } = sandbox(t);
  auto.start({
    steps: [
      { action: 'drag', from: [0.3, 0.2], to: [1, 1], input: 'touch', duration: 100 },
      { action: 'tap', target: [0.5, 0.5], input: 'pointer', duration: 0 },
      { action: 'key', code: 'KeyD', duration: 5000 },
    ],
  });
  tick();
  tick(100);
  tick();
  tick();
  auto.stop();
  assert.equal(timers.size, 0);
  assert.deepEqual(
    trace.map((e) => e.type),
    ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'pointerup', 'keydown', 'keyup'],
  );
  assert.deepEqual(trace[2].changed[0].slice(1, 3), [399, 799]);
  assert.equal(trace.at(-1).key, 'd');
  assert.equal(trace.at(-1).keyCode, 68);
});

test('missing or covered targets time out, links are blocked without dispatch', (t) => {
  const { node, events, statuses, tick, auto } = sandbox(t);
  for (const target of ['#missing', '#covered']) {
    node.contains = () => false;
    auto.start({ steps: [{ action: 'tap', target, timeout: 100 }] });
    tick();
    tick(101);
    assert.equal(statuses.at(-1).state, 'error');
    assert.match(statuses.at(-1).message, /超时/);
  }
  node.closest = (s) => (s.includes('a[href]') ? node : null);
  auto.start({ steps: [{ action: 'tap', target: [0.5, 0.5] }] });
  tick();
  assert.match(statuses.at(-1).message, /链接/);
  assert.equal(events.length, 0);
});

test('uncaptured DOM drops reach the destination while pointer capture retains the source', (t) => {
  const { node, auto, tick, events } = sandbox(t);
  const cell = new Element();
  document.elementFromPoint = (x) => (x >= 200 ? cell : node);
  const steps = [{ action: 'drag', from: [0.2, 0.3], to: [0.8, 0.3], duration: 100 }];
  for (const expected of [node, cell]) {
    auto.start({ steps });
    tick();
    tick(100);
    assert.equal(events.at(-1).target, expected);
    node.setPointerCapture = () => {};
  }
});

test('pause preserves a scripted hold in replay, explicit cancellation while paused records its release', (t) => {
  const { node, auto, tick, clock, events } = sandbox(t);
  const random = Math.random;
  t.after(() => {
    Math.random = random;
  });
  const replay = createReplayRuntime(() => {}, clock.gameTime, 'test');
  clock.progress = () => ({});
  replay.connect(clock);
  auto.start({ steps: [{ action: 'key', code: 'Space', duration: 500 }] });
  tick(16);
  clock.paused = true;
  replay.pause();
  tick(800);
  assert.equal(events.length, 1);
  auto.stop();
  replay.capture({ serial: 1 });
  const { rows } = replay.makePlan(1, 1, 1);
  assert.deepEqual(
    rows.map((r) => r.input?.type || r.kind),
    ['keydown', 'release', 'keyup'],
  );
  const player = createInputPlayer();
  player.play(rows[0].input, node);
  player.release(rows[1].manualOnly);
  assert.equal(events.at(-1).type, 'keydown');
  player.play(rows[2].input, node);
  player.release();
  assert.equal(events.length, 4);
  assert.equal(events.at(-1).type, 'keyup');
  player.finish();
});
