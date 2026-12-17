import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayRuntime } from '../../src/runtime/replay.js';
import { withReplayPlan } from '../../src/source/preview.js';

function runtime(t) {
  const original = Math.random;
  const listeners = {};
  globalThis.window = {
    setTimeout,
    addEventListener: (name, fn) => (listeners[name] = fn),
  };
  globalThis.document = { body: { innerText: 'score 1' } };
  globalThis.innerWidth = 360;
  globalThis.innerHeight = 640;
  t.after(() => {
    Math.random = original;
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
  });
  const clock = {
    paused: false,
    epochOffset: 1234,
    gameTime: () => 42,
    progress: () => ({ timers: [], animations: [] }),
  };
  const replay = createReplayRuntime(
    () => {},
    () => 0,
    'session',
  );
  replay.connect(clock);
  return { replay, clock, listeners };
}

test('a retained frame replays its complete startup prefix without events or frames from the future', (t) => {
  const { replay, clock, listeners } = runtime(t);
  replay.beforeFrame(5);
  replay.afterFrame();
  replay.capture({ serial: 1 });
  globalThis.innerWidth = 400;
  listeners.resize();
  const edit = { id: 5, values: [1, 2, 3] };
  replay.edit('transform', edit);
  edit.values[0] = 99;
  replay.capture({ serial: 2 });
  replay.timer({ order: 1, delay: 20, repeating: true });
  replay.capture({ serial: 3 });
  replay.release(2);
  assert.throws(() => replay.makePlan(2, 1, 3));
  clock.paused = true;
  assert.throws(() => replay.makePlan(1, 1, 3));
  const plan = replay.makePlan(2, 1, 3);
  assert.deepEqual(
    plan.rows.map((r) => r.kind),
    ['frame', 'resize', 'edit'],
  );
  assert.equal(plan.rows.at(-1).payload.values[0], 1);
  assert.deepEqual(
    plan.frames.map(([id]) => id),
    [2],
  );
  assert.equal(plan.viewport.width, 360);
  assert.equal(plan.rows[1].viewport.width, 400);
  assert.equal(plan.highSerial, 3);
  replay.capture({ serial: 4 }, true);
  assert.deepEqual(replay.makePlan(2, 1, 4).rows, plan.rows);
});

test('a full event log leaves earlier samples usable and marks later samples as video-only', (t) => {
  const { replay, clock } = runtime(t);
  replay.capture({ serial: 1 });
  for (let i = 0; i < 120001; i++) replay.timer({ order: 1, delay: 1, repeating: true });
  const late = { serial: 2 };
  replay.capture(late);
  assert.ok(!late.canRestore);
  assert.match(late.unavailable, /上限/);
  clock.paused = true;
  assert.deepEqual(replay.makePlan(1, 1, 2).rows, []);
  assert.throws(() => replay.makePlan(2, 1, 2));
});

test('a read-only inspection carries one target and only its prefix, leaving other frames available', (t) => {
  const { replay, clock } = runtime(t);
  for (const serial of [1, 2, 3]) {
    replay.beforeFrame(serial);
    replay.afterFrame();
    replay.capture({ serial });
  }
  clock.paused = true;
  const probe = replay.makePlan(2, 1, 3, true);
  assert.equal(probe.inspectOnly, true);
  assert.deepEqual(
    probe.frames.map(([id]) => id),
    [2],
  );
  assert.deepEqual(
    probe.rows.map((r) => r.stamp),
    [1, 2],
  );
  assert.deepEqual(
    replay.makePlan(3, 1, 3).frames.map(([id]) => id),
    [1, 2, 3],
  );
  assert.equal(replay.canInspect({ serial: 2, generation: 1 }), false);
});

test('calendar reads during startup and successive timer callbacks remain independently bounded', (t) => {
  const { replay, clock } = runtime(t);
  replay.calendar(1800);
  replay.calendar(1810);
  replay.timer({ order: 1, delay: 100, repeating: true });
  for (let i = 0; i < 80; ++i) assert.equal(replay.calendar(1910 + i), 1910 + i);
  replay.timer({ order: 1, delay: 100, repeating: true });
  replay.calendar(2010);
  replay.capture({ serial: 1 });
  clock.paused = true;
  const plan = replay.makePlan(1, 1, 1);
  assert.deepEqual(plan.bootDates, [1800, 1810]);
  assert.equal(plan.rows[0].dates.length, 64);
  assert.deepEqual(plan.rows[1].dates, [2010]);
});

test('the replay bootstrap keeps inputs, signatures and literal script terminators out of the frame source', () => {
  const doc = '<script>window.__reviewSession="session";\nstart();</script>';
  const plan = {
    serial: 4,
    seed: 42,
    boot: { scene: '</script>' },
    rows: [{ key: 'privateInput' }],
    frames: ['privatePixelData'],
  };
  const code = withReplayPlan(doc, 'session', plan);
  assert.equal(code.match(/<\/script>/g).length, 1);
  assert.doesNotMatch(code, /privateInput|privatePixelData/);
  assert.throws(() => withReplayPlan(doc, 'other', plan));
});
