import test from 'node:test';
import assert from 'node:assert/strict';
import { modelBounds } from '../../src/runtime/adapters/instance-projection.js';

test('instance centres and radii come from each transformed mesh, including an occluded mesh', () => {
  const screen = {
    toFloat64Array: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -4, 0, 0, 0, 0, 1],
  };
  const points = new Float32Array([
    -1, -1, -0.25, 1, 1, 1, 0.25, 1,
    -1, -1, 0.5, 1, 1, 1, 1, 1,
  ]);
  const [front, back] = modelBounds({ screen }, points, 2);
  assert.deepEqual(front.center, [0, 0, 0]);
  assert.deepEqual(back.center, [0, 0, -3]);
  assert.equal(front.radius, Math.sqrt(3));
  assert.equal(back.radius, front.radius);
});

test('perspective focus divides transformed points by recovered homogeneous W', () => {
  const screen = {
    toFloat64Array: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 0, -1, 0],
  };
  const vertices = new Float32Array([2, 4, 1, 8, 6, 4, 1, 8]);
  const [model] = modelBounds({ screen }, vertices, 2);
  assert.deepEqual(model.center, [2, 2, -4]);
  assert.equal(model.radius, 1);
});
