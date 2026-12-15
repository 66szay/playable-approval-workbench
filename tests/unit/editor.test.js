import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../../src/host/state.js';
import { createBridge } from '../../src/host/bridge.js';
import { newSession } from '../../src/review/session.js';
import { limits, trackPerformance } from '../../src/review/metrics.js';
import { exportBundle } from '../../src/review/format.js';
import { groupPatch, gesturePayload } from '../../src/editor/vectors.js';
import { withLayout, withParams } from '../../src/source/index.js';
import { createQueue } from '../../src/workspace/queue.js';

test('isolates editor instances and maintains bounded metrics without losing overall totals', () => {
  const first = createState(),
    next = createState();
  first.scene.selectedIds.add('wheel');
  assert.equal(next.scene.selectedIds.size, 0);
  const session = newSession('test.html', 'import', 100);
  for (let i = 0; i < 300; i++) {
    const sample = { frame: i, elapsedMs: i * 5000, fps: i % 2 ? 30 : 60, drawCalls: i };
    trackPerformance(session, sample);
    trackPerformance(session, sample);
  }
  const history = session.performanceHistory;
  assert.equal(history.overall.samples, 300);
  assert.equal(history.overall.drawCalls.max, 299);
  assert.equal(history.overall.fps.mean, 45);
  assert.ok(history.buckets.length <= limits.buckets);
  assert.equal(session.performance.length, limits.metrics);
  assert.equal(session.dropped.performance, 300 - limits.metrics);
  assert.deepEqual(exportBundle(session).sessions, [session]);
});

test('group movement preserves offsets and a gizmo moves only selected roots', () => {
  const parent = { target: { id: 'parent' }, before: { position: [10, 1, 1], scale: [2, 1, 1] } };
  const child = { target: { id: 'child' }, before: { position: [2, 1, 2], scale: [1, 1, 1] } };
  const members = [parent, child],
    patch = { position: [13, 1, 1], scale: [3, 1, 1] };
  assert.deepEqual(groupPatch(members, parent.before, patch)[1], {
    id: 'child',
    position: [5, 1, 2],
    scale: [1.5, 1, 1],
  });
  const drag = { id: 'parent', members, roots: new Set(['parent']), before: parent.before };
  assert.deepEqual(gesturePayload(drag, patch).entries, [{ id: 'parent', ...patch }]);
  assert.deepEqual(gesturePayload(drag, null, true).entries, [{ id: 'parent', ...parent.before }]);
});

test('bridge ignores stale frames and sessions and cancels pending reads on file switch', async () => {
  let message;
  const source = {
    postMessage(m) {
      message = m;
    },
  };
  const bridge = createBridge({
    frame: () => ({ contentWindow: source }),
    session: () => 'current',
    replies: ['inspection'],
  });
  const result = bridge.request('inspect', { id: 'example' });
  const reply = { ...message, type: 'inspection' };
  assert.equal(bridge.receive({ source: {}, data: reply }), undefined);
  assert.equal(bridge.receive({ source, data: { ...reply, session: 'previous' } }), undefined);
  assert.equal(bridge.receive({ source, data: { ...reply, channel: 'other' } }), undefined);
  assert.equal(bridge.pendingCount, 1);
  bridge.receive({ source, data: reply });
  assert.equal((await result).id, 'example');
  const pending = bridge.request('inspect');
  bridge.reset();
  await assert.rejects(pending, /切换/);
  assert.equal(bridge.pendingCount, 0);
});

test('imports invalidate queued work, reloads of the same source keep ordering', async () => {
  let current = { name: 'base', sequence: { tail: Promise.resolve() } };
  const seen = [];
  const { queue } = createQueue(
    () => current,
    (message) => seen.push(message),
  );
  queue(() => {
    current = { ...current, name: 'reload' };
  });
  await queue((s) => seen.push(s.name));
  const stale = queue(() => seen.push('stale'));
  current = { name: 'second', sequence: { tail: Promise.resolve() } };
  await stale;
  await queue((s) => seen.push(s.name));
  assert.deepEqual(seen, ['reload', 'second']);
});

test('successive edits replace their own loaders, preserving the original game script', () => {
  const original = '<!doctype html><html><head></head><body><script>window.game=1</script></body></html>';
  const edits = new Map([
    [
      'a',
      {
        adapter: 'custom',
        record: { kind: 'visibility', target: { id: 'score' }, after: { localVisible: false } },
      },
    ],
  ]);
  const once = withLayout(withParams(original, { reward: 3 }), edits);
  const updated = withParams(withLayout(once, edits), { reward: 7, caption: '</script>' });
  for (const type of ['layout', 'params']) {
    assert.equal(updated.split('id="review-' + type + '-loader"').length, 2);
  }
  assert.match(updated, /"reward":7/);
  assert.match(updated, /"localVisible":false/);
  assert.ok(updated.includes('\\u003c/script>'));
  assert.ok(updated.endsWith('<body><script>window.game=1</script></body></html>'));
});
