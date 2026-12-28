import test from 'node:test';
import assert from 'node:assert/strict';
import { recordingProfile, recordingInterval, usesStyleCache } from '../../src/runtime/state-budget.js';

const profile = (count, canvas = false) =>
  recordingProfile(null, {
    querySelector: (name) => name === 'canvas' && canvas,
    getElementsByTagName: () => ({ item: (i) => i < count }),
  });

test('scene renderers take precedence over an HTML HUD and never prefetch DOM styles', () => {
  for (const [scene, expected] of [
    [{ kind: 'cocos', three: true }, 'cocos'],
    [{ kind: 'custom', three: true }, 'three'],
    [{ webglHistory: {} }, 'webgl'],
    [null, 'native'],
  ]) {
    assert.equal(recordingProfile(scene, null, true), expected);
    assert.equal(usesStyleCache(expected), false);
    assert.equal(recordingInterval(expected, 0, 0), 1000 / 24);
    assert.equal(recordingInterval(expected, 12, 0, true), 32);
  }
});

test('a loader, small canvas, mixed scene and large HTML scene select independent budgets', () => {
  assert.equal(profile(1), 'dom');
  assert.equal(profile(1, true), 'canvas');
  assert.equal(profile(79), 'dom');
  assert.equal(profile(80), 'large-dom');
  assert.equal(profile(500, true), 'mixed-2d');
  assert.equal(profile(1200, true), 'mixed-2d');
  for (const type of ['large-dom', 'mixed-2d']) {
    assert.equal(usesStyleCache(type), true);
    assert.equal(recordingInterval(type, 0, 0), 160);
    assert.equal(recordingInterval(type, 0, 0, true), 100);
    assert.equal(recordingInterval(type, 18, 0), 360);
    assert.equal(recordingInterval(type, 18, 0, true), 180);
    assert.equal(recordingInterval(type, 100, 0, true), 250);
  }
});
