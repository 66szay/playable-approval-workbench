import test from 'node:test';
import assert from 'node:assert/strict';
import { editTexture } from '../../src/runtime/adapters/instance-renderer.js';
import { drawTransform } from '../../src/runtime/adapters/webgl-camera.js';
import { renderPose, renderDetails } from '../../src/runtime/adapters/render-transform.js';

const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1, -4, 1];
const uniform = (m) => ({ method: 'uniformMatrix4fv', args: [{}, false, m] });

test('raw WebGL requires one affine model matrix and keeps a separate view transform', () => {
  const values = new Map([['projection', uniform(matrix)]]);
  assert.equal(drawTransform(values), undefined);
  values.set('modelview', uniform(matrix));
  assert.deepEqual(drawTransform(values).center, [0.5, 1, -4]);
  values.set('m', uniform(matrix));
  assert.equal(drawTransform(values), undefined);
  values.delete('modelview');
  const view = matrix.slice();
  view[12] = 10;
  values.set('view', uniform(view));
  assert.equal(drawTransform(values).view, view);
  assert.deepEqual(drawTransform(values).center, [0.5, 1, -4]);
  for (const invalid of [
    matrix.slice(0, 15),
    matrix.with(3, 0.5),
    matrix.with(15, 0),
    matrix.with(12, NaN),
  ]) {
    values.set('m', uniform(invalid));
    assert.equal(drawTransform(values), undefined);
  }
});

test('render-space edits are absolute, detached and reset each omitted field', () => {
  const center = [4, 6, 9];
  const patch = { position: [30, 80, 20], rotation: [0, 45, 90], scale: [2, 1, 3], localVisible: false };
  const pose = renderPose(center, patch);
  assert.deepEqual(pose, patch);
  pose.position[0] = 0;
  assert.equal(patch.position[0], 30);
  const reset = renderPose(center, { localVisible: true });
  assert.deepEqual(reset, { position: center, rotation: [0, 0, 0], scale: [1, 1, 1], localVisible: true });
  assert.notEqual(reset.position, center);
  assert.equal(renderDetails(pose).gizmo, undefined);
  for (const bad of [
    { rotation: null },
    { scale: [1, 1] },
    { position: [1, 2, Infinity] },
    { localVisible: 0 },
  ])
    assert.throws(() => renderPose(center, bad));
});

test('WebGL handles account for CSS placement and the perspective divide, including the Z derivative', (t) => {
  globalThis.DOMMatrix = class {
    rotate() {
      return this;
    }
    transformPoint(point) {
      return point;
    }
  };
  t.after(() => delete globalThis.DOMMatrix);
  const pose = renderPose([0.5, 1, -4]);
  const projection = {
    transformPoint({ x = 0, y = 0, z = 0 }) {
      return { x: 2 * x, y: 2 * y, z: 0, w: -z };
    },
  };
  const details = renderDetails(pose, projection, { left: 25, top: 60, width: 400, height: 600 });
  assert.deepEqual(details.gizmo.origin, [275, 210]);
  assert.deepEqual(
    details.gizmo.moveAxes.map((axis) => axis.map((n) => n || 0)),
    [
      [100, 0],
      [0, -150],
      [12.5, -37.5],
    ],
  );
  assert.deepEqual(details.gizmo.scaleAxes, details.gizmo.moveAxes);
  assert.deepEqual(details.gizmo.rotationRings[2], details.gizmo.moveAxes.slice(0, 2));
  assert.equal(renderDetails(renderPose([0, 0, 1]), projection).gizmo, undefined);
});

test('per-instance transforms span texture rows without changing unedited or neighbouring instance keys', () => {
  const changes = new Map([
    [1, { localVisible: false }],
    [127, { localVisible: true, matrix }],
    [128, { localVisible: false }],
    [10000, { localVisible: true, matrix }],
  ]);
  const data = editTexture(10000, changes);
  assert.equal(data.length, 79 * 640 * 4);
  assert.equal(data[20], -1);
  assert.equal(data[128 * 20], -1);
  for (const key of [127, 10000]) {
    const start = key * 20;
    assert.equal(data[start], 1);
    assert.deepEqual(Array.from(data.subarray(start + 4, start + 20)), matrix);
  }
  for (const key of [0, 2, 126, 129, 9999])
    assert.ok(data.subarray(key * 20, (key + 1) * 20).every((n) => n === 0));
  assert.ok(editTexture(128, new Map()).every((n) => n === 0));
  assert.throws(() => editTexture(9999, changes));
  assert.throws(() => editTexture(1, new Map([[1, { localVisible: true, matrix: matrix.with(7, NaN) }]])));
});
