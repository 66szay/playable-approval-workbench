import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, recordedNote, timecode } from '../../src/timeline/history.js';
import { hitsAt, pointInFrame } from '../../src/timeline/inspection.js';
import { parameterSnapshot } from '../../src/runtime/state-recorder.js';

test('long state timelines keep the opening, old stops and recent samples through compaction', () => {
  const h = createHistory({ maxIndexBytes: 64 });
  const discarded = [];
  for (let i = 1; i <= 15000; i++) {
    const sample = {
      serial: i,
      ms: i * 100,
      stateOnly: true,
      stop: i === 12 || i === 4118,
      pin: i === 310,
      note: i === 602,
      objectData: 'state-' + i,
    };
    h.add(sample);
    discarded.push(...h.takeDropped());
    assert.ok(h.frames.length <= 4096);
  }
  assert.equal(h.frames.length + discarded.length, 15000);
  assert.equal(h.stats().bytes, 0);
  assert.equal(h.frames[0].serial, 1);
  assert.equal(h.frames.at(-1).serial, 15000);
  for (const id of [12, 4118, 310, 602]) {
    assert.equal(h.nearest(id * 100).serial, id);
    if (id === 12 || id === 4118) assert.ok(h.nearest(id * 100).objectIndex);
  }
  h.truncate(h.nearest(411800));
  assert.equal(h.nearest(1200).serial, 12);
  assert.ok(h.add({ serial: 15001, stateOnly: true, ms: 412000 }));
});

test('approval snapshots use only values available at the recorded point', () => {
  const src = {
    values: { speed: 0, checked: false, token: 'private', hidden: 8 },
    descriptors: [
      { path: 'speed', type: 'number' },
      { path: 'checked', type: 'boolean' },
      { path: 'absent', default: 1 },
      { path: 'token' },
      { path: 'hidden', hidden: true },
    ],
  };
  const saved = parameterSnapshot(src);
  src.values.speed = 9;
  assert.deepEqual(
    JSON.parse(saved).map((f) => [f.path, f.value]),
    [
      ['speed', 0],
      ['checked', false],
    ],
  );
});

function frame(serial, ms, size = 1) {
  return {
    serial,
    ms,
    blob: { size },
    metrics: { frame: serial * 6, elapsedMs: ms },
    viewport: { width: 450, height: 800 },
    surface: 'composite',
  };
}

test('time-based seek is bounded and skips out-of-order encodes', () => {
  const h = createHistory();
  assert.equal(h.nearest(0), null);
  for (const item of [frame(1, 50), frame(2, 150), frame(4, 520)]) assert.ok(h.add(item));
  assert.ok(!h.add(frame(3, 410)));
  assert.equal(h.nearest(-1).serial, 1);
  assert.equal(h.nearest(240).serial, 2);
  assert.equal(h.nearest(520).serial, 4);
  assert.equal(h.nearest(1000).serial, 4);
  assert.equal(timecode(59999), '00:59.99');
  assert.equal(timecode(60000), '01:00.00');
});

test('recording releases by age, count, bytes and preview reset', () => {
  const h = createHistory({ maxBytes: 10, maxMs: 120, maxCount: 2 });
  for (let i = 1; i <= 3; i++) h.add(frame(i, i));
  assert.deepEqual(
    h.frames.map((f) => f.serial),
    [2, 3],
  );
  h.add(frame(4, 10, 10));
  assert.equal(h.frames.length, 1);
  h.add(frame(5, 20));
  h.add(frame(6, 145));
  assert.deepEqual(
    h.frames.map((f) => f.serial),
    [6],
  );
  h.clear();
  assert.ok(h.add(frame(1, 0, 10)));
  assert.equal(h.frames.length, 1);
});

test('review notes store the historical sample and keep compressed frames out of the journal', () => {
  const f = frame(21, 2246);
  const note = recordedNote(f);
  assert.equal(note.frameSource, 'recording');
  assert.equal(note.elapsedMs, 2246);
  assert.equal(note.frame, 126);
  assert.equal(note.recordedFrame, 21);
  assert.ok(!('blob' in note));
  assert.notEqual(f.metrics, note.metrics);
  assert.notEqual(f.viewport, note.viewport);
});

test('deduplicated hit indexes roll independently of JPEG retention and release on branch/reset', () => {
  const h = createHistory({ maxIndexBytes: 12 });
  const add = (n, text) => h.add({ ...frame(n, n, 100), objectData: text });
  add(1, 'one');
  add(2, 'one');
  add(3, 'two');
  assert.equal(h.stats().indexBytes, 12);
  assert.equal(h.frames[0].objectIndex, h.frames[1].objectIndex);
  add(4, 'xyz');
  assert.equal(h.stats().indexBytes, 12);
  assert.ok(h.frames[0].indexEvicted && h.frames[1].indexEvicted);
  assert.equal(h.frames[2].objectIndex.text, 'two');
  assert.equal(h.frames[0].objectIndex, undefined);
  assert.equal(h.frames.length, 4);
  assert.ok(!('objectIndex' in recordedNote(h.frames[2])));
  h.truncate(h.frames[2]);
  assert.deepEqual(h.stats(), { bytes: 300, indexBytes: 6, count: 3 });
  add(7, 'new');
  assert.equal(h.stats().indexBytes, 12);
  h.clear();
  assert.deepEqual(h.stats(), { bytes: 0, indexBytes: 0, count: 0 });
});

test('history picks use the recorded CSS viewport and descend through overlapping layers', () => {
  const rect = { left: 105, top: 10, width: 200, height: 400 };
  const view = { width: 400, height: 800 };
  const hit = pointInFrame(rect, view, 155, 210);
  assert.deepEqual(hit, { x: 100, y: 400 });
  assert.equal(pointInFrame(rect, view, 305, 210), undefined);
  const nodes = [0, 1, 2].map((id) => ({ id, bounds: { x: 100, y: id * 300, w: 50, h: 500 } }));
  assert.deepEqual(
    hitsAt({ nodes }, hit).map((n) => n.id),
    [1, 0],
  );
  assert.deepEqual(hitsAt({ nodes }, { x: 150, y: 400 }), []);
});
