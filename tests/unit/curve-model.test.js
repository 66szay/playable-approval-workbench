import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curveLimits, curvePath, curveProblem, insertion, plotRange, sortedKeys, validCurve,
} from '../../src/parameters/curve-model.js';

const id = (n) => n;
const plain = curveLimits({});
const normalized = curveLimits({ normalized: true });
const initial = [{ time: 0, value: 0 }, { time: 0.5, value: 1 }, { time: 1, value: 0 }];

test('curve editing retains native values, tangents, metadata and the untouched source', () => {
  const data = [{ time: 9, value: -6, meta: [1, false] }, { time: -8, value: 15, leftTangent: 3 }];
  const keys = sortedKeys(data);
  keys[0].value = 2;
  assert.equal(data[1].value, 15);
  assert.equal(keys[0].leftTangent, 3);
  assert.deepEqual(keys[1].meta, [1, false]);
  const fit = plotRange(keys, data, plain);
  assert.ok(fit.time[0] < -8 && fit.time[1] > 9);
  assert.ok(fit.value[0] < -6 && fit.value[1] > 15);
  assert.equal(curveProblem(keys, plain), '');
  assert.equal(validCurve([{ time: 1, value: Infinity }]), false);
  assert.equal(validCurve([{ time: 1 }]), false);
});

test('empty and single-key fields permit insertion and have usable, nonzero axes', () => {
  assert.ok(validCurve([]));
  const limits = curveLimits({ timeMin: -3, timeMax: 2, min: 20, max: 30 });
  assert.deepEqual(insertion([], -1, limits), { time: -3, value: 20 });
  const key = { time: 2, value: 30 };
  assert.deepEqual(insertion([key], 0, limits), { time: 1, value: 30 });
  assert.deepEqual(insertion(initial, 1, normalized), { time: 0.75, value: 0.5 });
  for (const keys of [[], [key]]) {
    const { time, value } = plotRange(keys, [], plain);
    assert.ok(time[1] > time[0] && value[1] > value[0]);
  }
});

test('fixed ends and normalized limits apply independently and only when requested', () => {
  assert.equal(curveProblem(initial, normalized, initial), '');
  assert.ok(curveProblem(initial.slice(1), normalized, initial));
  assert.ok(curveProblem([{ time: 0, value: 2 }], normalized));
  assert.ok(curveProblem([initial[0], initial[0]], plain));
  assert.equal(curveProblem([{ time: -3, value: -2 }], plain), '');
  assert.deepEqual(plotRange(initial, [], normalized), { time: [0, 1], value: [0, 1] });
});

test('line, held, cosine and weighted Cocos cubic previews keep their own segment shapes', () => {
  const keys = [{ time: 0, value: 1 }, { time: 6, value: 3 }];
  assert.equal(curvePath(keys, null, id, id), 'M0 1L6 3');
  assert.equal(curvePath(keys, 'step', id, id), 'M0 1H6L6 3');
  assert.match(curvePath(keys, 'cosine', id, id), /^M0 1L2 1\.5L4 2\.5L6 3$/);
  keys[0].interpolationMode = 2;
  keys[0].rightTangent = 1;
  keys[1].leftTangent = -2;
  assert.equal(curvePath(keys, null, id, id), 'M0 1C2 3 4 7 6 3');
  keys[0].tangentWeightMode = 2;
  keys[0].rightTangentWeight = Math.SQRT2;
  assert.equal(curvePath(keys, null, id, id), 'M0 1C1 2 4 7 6 3');
});
