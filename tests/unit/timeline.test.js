import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, recordedNote, timecode } from '../../src/timeline/history.js';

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
