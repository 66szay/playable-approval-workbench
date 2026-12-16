import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresentationTrack, nearestState } from '../../src/timeline/track.js';
import { retirementBatch, sampleInterval } from '../../src/runtime/state-budget.js';
import { createHistory } from '../../src/timeline/history.js';

const point = (serial, localState = null, extra = {}) => ({
  serial,
  ms: serial * 100,
  stateOnly: true,
  trace: true,
  localState,
  ...extra,
});
test('trace-only boot and gaps cannot become playback points or substitute object metadata', () => {
  const frames = [
    point(1),
    point(2),
    point(3, 'cocos', { objectIndex: 'first' }),
    point(4),
    point(5, 'cocos', { objectIndex: 'second' }),
  ];
  const track = createPresentationTrack(frames);
  for (const f of frames) track.added(f);
  assert.deepEqual(
    track.points.map((f) => f.serial),
    [3, 5],
  );
  assert.equal(track.resolve(frames[0]), frames[2]);
  assert.equal(nearestState(track.points, 395), frames[2]);
  assert.equal(nearestState(track.points, 405), frames[4]);
  track.reject(frames[2]);
  assert.equal(track.resolve(frames[2]).objectIndex, 'second');
  assert.equal(frames[2].localState, 'cocos');
  track.rebuild(true);
  assert.equal(track.points.length, 2);
  frames.splice(3);
  frames[2].localState = null;
  track.rebuild(true);
  assert.equal(track.available, false);
  assert.equal(track.points, frames);
});
test('restored sessions use the rebuilt local states and preserve earlier stopped samples', () => {
  const frames = [point(7, '2d', { stop: true }), point(9, '2d'), point(10, '2d')];
  const track = createPresentationTrack(frames);
  track.rebuild();
  frames.length = 2;
  frames[1].localState = null;
  track.rebuild(true);
  assert.deepEqual(track.points, [frames[0]]);
  frames.push(point(11, '2d'));
  track.added(frames.at(-1));
  assert.deepEqual(track.points, [frames[0], frames[2]]);
});
test('adaptive sampling backs off under load and bounds the highest frequency', () => {
  assert.equal(sampleInterval(0, 0), 1000 / 24);
  assert.equal(sampleInterval(6, 300), 120);
  assert.ok(sampleInterval(0, 128 * 1024) > 80);
  assert.equal(sampleInterval(300, 2000000), 500);
});
test('memory pressure thins older states but leaves opening, recent motion and protected stops', () => {
  let ids = Array.from({ length: 800 }, (_, i) => i + 1);
  for (let i = 0; i < 20; i++) {
    const gone = new Set(retirementBatch(ids));
    ids = ids.filter((k) => !gone.has(k));
  }
  assert.equal(ids[0], 1);
  assert.equal(ids.at(-1), 800);
  assert.ok(ids.includes(799));
  assert.ok(ids.length < 300);
  const history = createHistory({ maxIndexBytes: 2400 });
  for (let i = 1; i <= 9000; i++)
    history.add(
      point(i, i > 12 ? '2d' : null, { objectData: i > 12 ? 'state-' + i : undefined, stop: i === 55 }),
    );
  assert.equal(history.frames.find((f) => f.localState).serial, 13);
  assert.ok(history.frames.find((f) => f.serial === 55).objectIndex);
  assert.ok(history.frames.find((f) => f.serial === 13).objectIndex);
  assert.ok(history.stats().indexBytes <= 2400);
});
