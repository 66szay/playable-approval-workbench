import test from 'node:test';
import assert from 'node:assert/strict';
import { liveLayer, trackWebGL, paintRecording } from '../../src/runtime/recording-surface.js';

function fixture(t, recording = () => true) {
  let copies = 0;
  class Canvas extends EventTarget {
    width = 1280;
    height = 720;
    isConnected = true;
    localName = 'canvas';
    pixel = null;
    gl = {
      getContextAttributes: () => ({ preserveDrawingBuffer: this.preserved }),
      isContextLost: () => !!this.lost,
      clear: () => (this.pixel = null),
      drawArrays: (value) => (this.pixel = value),
    };
    getContext(kind) {
      if (kind !== '2d') return this.gl;
      return {
        drawImage: (source) => {
          ++copies;
          this.pixel = source.pixel;
        },
      };
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 };
    }
  }
  let visible;
  Object.assign(globalThis, {
    HTMLCanvasElement: Canvas,
    innerWidth: 640,
    innerHeight: 360,
    getComputedStyle: () => ({ opacity: '1', backgroundColor: '#000' }),
    document: {
      documentElement: {},
      body: { querySelectorAll: () => [], childNodes: [] },
      createElement: () => new Canvas(),
      querySelectorAll: () => [visible],
    },
  });
  t.after(() => {
    for (const name of ['HTMLCanvasElement', 'innerWidth', 'innerHeight', 'getComputedStyle', 'document'])
      delete globalThis[name];
  });
  const gl = trackWebGL(recording);
  const samples = [];
  const destination = {
    canvas: { width: 640, height: 360 },
    setTransform() {},
    fillRect() {},
    drawImage: (source) => samples.push(source.pixel),
  };
  async function sample(canvas) {
    visible = canvas;
    await paintRecording(destination, gl, 640, 360);
    return samples.at(-1);
  }
  return { Canvas, gl, copies: () => copies, sample, samples };
}

test('a live note can reuse a discarded back buffer only until an unrecorded draw or resize', async (t) => {
  let enabled = true;
  const { Canvas } = fixture(t, () => enabled);
  const canvas = new Canvas();
  const ctx = canvas.getContext('webgl');
  ctx.drawArrays(7);
  await Promise.resolve();
  canvas.pixel = null;
  assert.equal(liveLayer(canvas).pixel, 7);
  enabled = false;
  ctx.drawArrays(8);
  assert.equal(liveLayer(canvas), canvas);
  enabled = true;
  ctx.drawArrays(9);
  await Promise.resolve();
  assert.equal(liveLayer(canvas).pixel, 9);
  canvas.width++;
  assert.equal(liveLayer(canvas), canvas);
});

for (const preserved of [true, false]) {
  test(`WebGL preserveDrawingBuffer=${preserved} keeps the last image between draws`, async (t) => {
    const { Canvas, gl, copies, sample, samples } = fixture(t);
    const canvas = new Canvas();
    canvas.preserved = preserved;
    // The browser's actual attributes take precedence over requested options.
    const original = canvas.gl.drawArrays;
    const ctx = canvas.getContext('webgl2', { preserveDrawingBuffer: !preserved });
    assert.equal(ctx.drawArrays === original, preserved);
    for (let frame = 1; frame <= 600; ++frame) {
      ctx.clear();
      ctx.drawArrays(-1);
      ctx.drawArrays(frame);
      if (frame % 5 === 0) assert.equal(await sample(canvas), frame);
      await Promise.resolve();
      if (!preserved) canvas.pixel = null; // Browser discards the buffer after presentation.
    }
    assert.equal(samples.length, 120);
    assert.equal(copies(), preserved ? 0 : 600);
    assert.equal(await sample(canvas), 600);
    assert.equal(copies(), preserved ? 0 : 600);
    assert.equal(gl.image(canvas) === canvas, preserved);
    if (!preserved) {
      assert.equal(gl.image(canvas).width, canvas.width);
      assert.equal(gl.image(canvas).height, canvas.height);
    }
  });
}

test('unknown attributes retain the last unsampled draw, and other canvases pass through', async (t) => {
  const { Canvas, gl, copies, sample } = fixture(t);
  const hud = new Canvas();
  hud.getContext('2d');
  assert.equal(gl.image(hud), hud);
  const unavailable = () => {
    throw Error('unavailable');
  };
  for (const read of [undefined, () => null, unavailable]) {
    const canvas = new Canvas();
    canvas.gl.getContextAttributes = read;
    canvas.getContext('experimental-webgl').drawArrays(42);
    await Promise.resolve();
    canvas.pixel = null;
    assert.equal(await sample(canvas), 42);
  }
  assert.equal(copies(), 3);
});

test('lost contexts drop pending and stale images and recheck attributes on restoration', async (t) => {
  const { Canvas, gl, copies, sample } = fixture(t);
  const canvas = new Canvas();
  const ctx = canvas.getContext('webgl');
  const wrapped = ctx.drawArrays;
  ctx.drawArrays(1);
  assert.equal(await sample(canvas), 1);
  ctx.drawArrays(2);
  for (const preserved of [true, false]) {
    canvas.lost = true;
    assert.equal(gl.image(canvas), null);
    const event = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    await Promise.resolve();
    assert.equal(copies(), 1);
    canvas.pixel = null;
    canvas.lost = false;
    canvas.preserved = preserved;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    assert.equal(gl.image(canvas), preserved ? canvas : null);
    assert.equal(canvas.getContext('webgl').drawArrays, wrapped);
    ctx.drawArrays(3);
    assert.equal(await sample(canvas), 3);
  }
  assert.equal(copies(), 2);
});
