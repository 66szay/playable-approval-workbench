import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudioHistory } from '../../src/timeline/audio-history.js';
import { activeAt, audioLanes, timeWindow } from '../../src/timeline/audio-track.js';

const hash = 'a'.repeat(64);
const workspace = {
  items: ['a.ogg', 'b.mp3', 'c.mp3'].map((name, i) => ({ name, i, mime: 'audio/mpeg' })),
  audioDigest: (i) => (i === 1 ? 'b'.repeat(64) : hash),
};
const shot = (id, start, end, extra = {}) => ({ id, voice: id, start, end, hash, ...extra });

test('short interval, silence and overlap remain on their actual time boundaries', async () => {
  const h = createAudioHistory();
  await h.open(workspace);
  const music = shot(1, 0, null, { loop: true });
  h.receive([shot(2, 90, 159), music, shot(3, 105, 146), shot(4, 159, 200, { muted: true, voice: 2 })]);
  assert.equal(h.uses(0).length, 3);
  assert.equal(h.uses(2)[0].shared, 2);
  assert.equal(h.uses(1).length, 0);
  const lanes = audioLanes(h.list(), 50, 310, 130);
  assert.deepEqual(
    lanes.map((c) => [c.lane, c.x, c.end]),
    [
      [0, 0, 130],
      [1, 20, 54.5],
      [2, 27.5, 48],
      [1, 54.5, 75],
    ],
  );
  assert.equal(h.list().filter((r) => activeAt(r, 105)).length, 3);
  assert.equal(h.list().filter((r) => activeAt(r, 159) && !r.muted).length, 1);
  h.receive([shot(1, 0, 180)]);
  h.trim(180);
  assert.equal(h.list().length, 1);
  h.reset();
  assert.deepEqual(h.uses(0), []);
});

test('late hashes, restore with reused ids and stale async lookups cannot cross previews', async () => {
  const h = createAudioHistory();
  let done;
  const old = h.open({
    ...workspace,
    audioDigest: () =>
      new Promise((resolve) => {
        done = resolve;
      }),
    items: workspace.items.slice(0, 1),
  });
  h.reset();
  await h.open({ ...workspace, items: workspace.items.slice(0, 1) });
  done('d'.repeat(64));
  await old;
  h.receive([shot(1, 123, null, { hash: '' })]);
  assert.deepEqual(h.uses(0), []);
  h.receive([shot(1, 123, null), shot(2, 220, 320)]);
  assert.equal(h.label(h.list()[0]), 'a');
  h.truncate(200);
  h.receive([shot(1, 200, 270)]);
  assert.deepEqual(
    h.uses(0).map((r) => r.end),
    [200, 270],
  );
});

test('bounded retention keeps a live loop and validates the frame payload', () => {
  const h = createAudioHistory(3);
  h.receive([null, {}, shot(1, 0, null), shot(2, 1, 2), shot(3, 2, 4), shot(4, 3, 5)]);
  h.receive([shot(5, Infinity, null), shot(6, 5, 4), shot(7, 5, undefined)]);
  assert.deepEqual(
    h.list().map((r) => r.start),
    [0, 2, 3],
  );
  h.receive([shot(1, 0, 0)]);
  assert.deepEqual(
    h.list().map((r) => r.start),
    [2, 3],
  );
});

test('zoom follows live, holds a scrub and snaps within the available history', () => {
  const middle = timeWindow(200, 1000, 500, 4);
  assert.deepEqual(middle, { from: 400, to: 600 });
  assert.deepEqual(timeWindow(200, 1000, 422, 4, middle), middle);
  assert.deepEqual(timeWindow(200, 1000, 210, 4, middle), { from: 200, to: 400 });
  assert.deepEqual(timeWindow(200, 1000, 1000, 4, middle), { from: 800, to: 1000 });
  assert.deepEqual(timeWindow(200, 1000, 700, 1, middle), { from: 200, to: 1000 });
});
