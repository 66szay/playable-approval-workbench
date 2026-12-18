import test from 'node:test';
import assert from 'node:assert/strict';
import { createCocosDelta } from '../../src/runtime/adapters/cocos-delta.js';

function fixture(t) {
  const canvas = {
    width: 8,
    height: 4,
    opacity: '0.75',
    imageRendering: 'pixelated',
    backgroundColor: 'transparent',
    getBoundingClientRect: () => ({ left: 1, top: 0, right: 3.6, bottom: 1.7, width: 2.6, height: 1.7 }),
    // Simulate a synchronous readback of the fully composited layer.
    rgba: [1, 2, 3, 255, 12, 34, 56, 255],
  };
  const calls = [];
  let allocated = 0;
  class Surface {
    constructor(width, height) {
      allocated++;
      this.width = width;
      this.height = height;
    }
    getContext(kind, options) {
      calls.push([kind, options]);
      return this;
    }
    clearRect() {}
    fillRect(...args) {
      calls.push([this.globalCompositeOperation, this.fillStyle, this.globalAlpha, ...args]);
    }
    drawImage(source, ...args) {
      calls.push(['draw', this.imageSmoothingEnabled, this.globalAlpha, ...args]);
      this.rgba = new Uint8ClampedArray(source.rgba);
    }
    getImageData() {
      if (canvas.tainted) throw Error('unreadable');
      return { data: this.rgba.slice() };
    }
    putImageData(image) {
      this.rgba = image.data;
    }
    transferToImageBitmap() {
      if (canvas.lost) throw Error('context lost');
      return { width: this.width, height: this.height, rgba: [...this.rgba] };
    }
  }
  const globals = {
    OffscreenCanvas: Surface,
    innerWidth: 4,
    innerHeight: 2,
    document: { body: { backgroundColor: 'transparent' }, documentElement: { backgroundColor: '#abc' } },
    getComputedStyle: (el) => el,
    window: { cc: { game: { canvas } } },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const k of Object.keys(globals)) delete globalThis[k];
  });
  return { canvas, calls, allocated: () => allocated };
}

const size = { width: 2, height: 1 };
const blank = [0, 0, 0, 0, 0, 0, 0, 0];

test('Cocos delta copies immediately, compares every channel and always uses the initial redraw', (t) => {
  const { canvas, calls, allocated } = fixture(t);
  const delta = createCocosDelta(size);
  assert.equal(typeof delta, 'function');
  assert.equal(calls.filter(([kind]) => kind === 'draw').length, 1);
  assert.deepEqual(delta(), { ...size, rgba: blank });
  canvas.rgba[0]++;
  const first = delta();
  assert.deepEqual(first.rgba, [2, 2, 3, 255, 0, 0, 0, 0]);
  assert.deepEqual(delta(), first);
  canvas.rgba[0]--;
  canvas.rgba[6]--;
  assert.deepEqual(delta().rgba, [0, 0, 0, 0, 12, 34, 55, 255]);
  assert.deepEqual(first.rgba, [2, 2, 3, 255, 0, 0, 0, 0]);
  canvas.rgba[6]++;
  assert.deepEqual(delta().rgba, blank);
  assert.equal(allocated(), 1);
});

test('Cocos delta aligns snapped CSS edges and resolves transparent pixels over recording backgrounds', (t) => {
  const { calls } = fixture(t);
  assert.ok(createCocosDelta(size));
  assert.deepEqual(calls, [
    ['2d', { willReadFrequently: true }],
    ['source-over', 'transparent', 0.75, 1, 0, 1, 1],
    ['draw', false, 0.75, 1, 0, 1, 1],
    ['destination-over', 'transparent', 1, 0, 0, 2, 1],
    ['destination-over', '#abc', 1, 0, 0, 2, 1],
    ['destination-over', '#11171b', 1, 0, 0, 2, 1],
  ]);
});

test('Cocos delta rejects invalid sizes before allocation and never reads a replaced canvas', (t) => {
  const { canvas, allocated } = fixture(t);
  for (const shot of [
    undefined,
    null,
    {},
    { width: -1, height: 1 },
    { width: 1.5, height: 4 },
    { width: 4097, height: 1 },
    { width: 2048, height: 2049 },
  ])
    assert.equal(createCocosDelta(shot), null);
  assert.equal(allocated(), 0);
  const delta = createCocosDelta(size);
  window.cc.game.canvas = { ...canvas };
  assert.equal(delta(), null);
  window.cc.game.canvas = canvas;
  canvas.width++;
  assert.equal(delta(), null);
  canvas.width--;
  globalThis.innerWidth++;
  assert.equal(delta(), null);
  globalThis.innerWidth--;
  canvas.tainted = true;
  assert.equal(delta(), null);
  assert.equal(createCocosDelta(size), null);
  canvas.tainted = false;
  canvas.lost = true;
  assert.equal(delta(), null);
  canvas.isConnected = false;
  assert.equal(createCocosDelta(size), null);
  delete window.cc;
  assert.equal(createCocosDelta(size), null);
});
