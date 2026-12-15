import test from 'node:test';
import assert from 'node:assert/strict';
import { keyframes, groupMarkers, reason } from '../../src/timeline/markers.js';

test('keyframes follow game time and the retained start when the history rolls over', () => {
  const frames = Array.from({ length: 10 }, (_, i) => ({ serial: i + 1, ms: 300 * i }));
  frames[2].highlight = 'input';
  frames[4].stop = true;
  frames[6].highlight = 'change';
  frames[7].highlight = 'resize';
  // Marking an old frame must not move the two latest cards backwards.
  frames[1].pin = true;
  frames[4].note = true;
  assert.deepEqual(keyframes(frames).map(reason), ['开始', '已标记', '操作', '批注', '画面变化', '视口变化']);
  assert.deepEqual(keyframes(frames.slice(3)).map(reason), ['起点', '批注', '画面变化', '视口变化']);
  assert.deepEqual(keyframes(frames.slice(3)).slice(-2), [frames[6], frames[7]]);
  assert.deepEqual(keyframes([]), []);
});

test('dense timelines retain every event and limit hit targets to the available pixels', () => {
  const frames = Array.from({ length: 1600 }, (_, i) => ({
    serial: i + 1,
    ms: 100000 + i * 75,
    highlight: 'input',
  }));
  const reviewed = frames[897];
  reviewed.note = true;
  for (const width of [200, 500, 1000]) {
    const groups = groupMarkers(keyframes(frames), frames[0].ms, frames.at(-1).ms, width);
    assert.ok(groups.length <= Math.floor(width / 9) + 1);
    assert.equal(
      groups.reduce((n, g) => n + g.count, 0),
      frames.length,
    );
    assert.ok(groups.some((g) => g.frame === reviewed));
    for (const [index, group] of groups.entries()) {
      assert.equal(group.at, (group.frame.ms - frames[0].ms) / (frames.at(-1).ms - frames[0].ms));
      if (index) assert.ok((group.at - groups[index - 1].at) * width >= 9);
    }
  }
});

test('coincident events show a single marker with reviewer actions first', () => {
  const events = [
    { ms: 850, highlight: 'input' },
    { ms: 850, stop: true },
    { ms: 850, pin: true },
    { ms: 850, note: true },
  ];
  for (let i = 1; i <= events.length; i++) {
    const groups = groupMarkers(events.slice(0, i), 850, 850, 600);
    assert.deepEqual(groups, [{ frame: events[i - 1], count: i, at: 0 }]);
  }
});
