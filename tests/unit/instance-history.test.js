import test from 'node:test';
import assert from 'node:assert/strict';
import { retainInstanceState } from '../../src/runtime/adapters/instance-capture.js';

const canvas = {
  width: 420,
  height: 720,
  isConnected: true,
  getBoundingClientRect: () => ({ x: 7, y: 8, width: 210, height: 360 }),
};
function fixture(size = 48) {
  const shared = { data: new Uint8Array(size) };
  const batch = {
    attributes: new Map([
      [0, { buffer: shared }],
      [1, { buffer: shared }],
    ]),
    values: new Map([['projection', new Float32Array(16)]]),
    instances: 2,
  };
  return {
    gl: new Proxy(
      {},
      {
        get() {
          throw Error('sampling unexpectedly accessed WebGL');
        },
      },
    ),
    width: 320,
    height: 320,
    batches: [batch],
    total: 2,
  };
}

test('instance checkpoints retain a bounded draw list, original CSS placement and no pixels', () => {
  const image = fixture();
  const { state, bytes } = retainInstanceState(image, canvas);
  image.batches.push(image.batches[0]);
  assert.equal(state.batches.length, 1);
  assert.deepEqual(state.layout, {
    x: 7,
    y: 8,
    width: 210,
    height: 360,
    sourceWidth: 420,
    sourceHeight: 720,
    viewportWidth: globalThis.innerWidth,
    viewportHeight: globalThis.innerHeight,
  });
  assert.ok(!('pixels' in state) && !('blob' in state));
  assert.equal(retainInstanceState(fixture(96), canvas).bytes - bytes, 48);
});

test('unavailable, oversized and detached instance samples fail without a readback', () => {
  assert.equal(retainInstanceState(null, canvas), null);
  assert.equal(retainInstanceState(fixture(8 * 1024 * 1024), canvas), null);
  assert.equal(retainInstanceState({ ...fixture(), total: 10001 }, canvas), null);
  assert.equal(retainInstanceState(fixture(), { ...canvas, isConnected: false }), null);
});
