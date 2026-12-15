import test from 'node:test';
import assert from 'node:assert/strict';
import { createRewind } from '../../src/runtime/rewind.js';
import { createHistory } from '../../src/timeline/history.js';

function fixture() {
  const released = [],
    messages = [];
  const clock = {
    paused: false,
    ms: 0,
    checkpoint() {
      return { ms: this.ms };
    },
    restore(s) {
      this.ms = s.ms;
    },
  };
  let value = 0,
    reject;
  const adapter = {
    capture: () => value,
    restore(v) {
      value = v;
      if (v === reject) throw Error('rejected');
    },
    release: (v) => released.push(v),
  };
  const rewind = createRewind({
    clock,
    driverForGame: () => adapter,
    send: (...args) => messages.push(args),
  });
  const capture = (serial) => {
    clock.ms = serial * 100;
    value = serial;
    const info = { serial, metrics: { elapsedMs: clock.ms }, viewport: { width: 320, height: 640 } };
    rewind.capture(info);
    assert.equal(info.canRestore, true);
    assert.ok(!('state' in info));
    return info;
  };
  return { clock, rewind, capture, released, messages, value: () => value, reject: (v) => (reject = v) };
}

test('checkpoint restoration keeps the original clock and game on failure, then discards the future on success', (t) => {
  globalThis.window = {};
  globalThis.innerWidth = 320;
  globalThis.innerHeight = 640;
  t.after(() => {
    delete globalThis.window;
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
  });
  const f = fixture();
  const { rewind, clock } = f;
  [1, 2, 3].forEach(f.capture);
  assert.throws(() => rewind.restore({ serial: 2 }));
  clock.paused = true;
  f.reject(2);
  assert.throws(() => rewind.restore({ serial: 2 }), /rejected/);
  assert.deepEqual([clock.ms, f.value(), rewind.generation], [300, 3, 0]);
  f.reject(null);
  assert.equal(rewind.restore({ serial: 2 }).generation, 1);
  assert.deepEqual([clock.ms, f.value()], [200, 2]);
  assert.throws(() => rewind.restore({ serial: 3 }));
  rewind.releaseBefore(2);
  assert.throws(() => rewind.restore({ serial: 1 }));
  f.capture(4);
  rewind.invalidate();
  assert.equal(f.messages[0][0], 'rewindInvalidated');
  assert.ok(f.released.includes(4));
  assert.throws(() => rewind.restore({ serial: 4 }));
});

test('truncation frees the compressed future and permits a different continuation', () => {
  const h = createHistory({ maxBytes: 6 });
  const frames = [1, 2, 3].map((serial) => ({ serial, ms: serial * 100, blob: { size: 2 } }));
  frames.forEach(h.add);
  h.truncate(frames[1]);
  assert.ok(frames[1].stop);
  assert.equal(h.nearest(350).serial, 2);
  assert.ok(h.add({ serial: 4, ms: 220, blob: { size: 2 } }));
  assert.deepEqual(
    h.frames.map((f) => f.serial),
    [1, 2, 4],
  );
  assert.throws(() => h.truncate(frames[2]));
});
