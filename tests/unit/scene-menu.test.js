import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneEntries } from '../../src/ui/scene-menu.js';

const points = [100, 180, 320, 800].map((ms, i) => ({ serial: i + 1, ms }));
const scene = (elapsedMs, name) => ({
  elapsedMs,
  kind: 'custom',
  name: 'scene',
  detail: { name, description: '场景说明' },
});

test('scene names bind only to available pictures after the event', () => {
  const { entries } = sceneEntries(points, [], null, [
    scene(125, '主场景'),
    scene(350, '空档'),
    scene(900, '尚未显示'),
    { ...scene(300, '旧分支'), supersededBy: 2 },
    { ...scene(300, '非场景'), kind: 'script' },
  ]);
  assert.deepEqual(entries.map((e) => e.frame.serial), [2, 1]);
  assert.deepEqual(entries[0].scene, { name: '主场景', description: '场景说明' });
});

test('exact history notes never move to neighbours, live notes group by the nearest available frame', () => {
  const note = { kind: 'annotation', elapsedMs: 310, text: '角色' };
  const { entries } = sceneEntries(points, [
    { ...note, recordedFrame: 99 },
    { ...note, elapsedMs: 1200 },
    { ...note, recordedFrame: 3 },
    { ...note, text: '放大', target: { name: '下载按钮' } },
    { ...note, supersededBy: 3 },
  ]);
  assert.deepEqual(entries.map((e) => e.frame.serial), [3, 1]);
  assert.equal(entries[0].note.count, 2);
  assert.equal(entries[0].note.approximate, true);
  assert.equal(entries[0].note.row.target.name, '下载按钮');
});

test('a long recording keeps the first frame, current position, and annotations ahead of automatic cuts', () => {
  const frames = points.map((f) => ({ ...f, highlight: 'input' }));
  frames[1].note = true;
  const { entries, more } = sceneEntries(frames, [], frames[2], [], 3);
  assert.equal(more, true);
  assert.deepEqual(entries.map((e) => e.frame.serial), [3, 2, 1]);
  assert.deepEqual(sceneEntries([], [], null), { entries: [], more: false });
});
