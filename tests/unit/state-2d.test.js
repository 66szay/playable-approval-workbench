import test from 'node:test';
import assert from 'node:assert/strict';
import { createState2D } from '../../src/runtime/full/state-2d.js';

// Deliberately no pixel readback or serialization APIs on these objects.
function fixture(t) {
  class Element {
    constructor(tag) {
      this.nodeType = 1;
      this.localName = tag;
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.isConnected = false;
    }
    get firstChild() {
      return this.children[0];
    }
    matches(list) {
      return list.split(',').includes(this.localName);
    }
    append(child) {
      if (this.children.length) this.children.at(-1).nextSibling = child;
      this.children.push(child);
      child.isConnected = this.isConnected;
    }
    replaceChildren(child) {
      this.children = [child];
    }
    remove() {
      this.isConnected = false;
    }
    attachShadow() {
      this.shadow = new Element('shadow');
      return this.shadow;
    }
    setAttribute() {}
    getRootNode() {
      return document;
    }
    getElementsByTagName() {
      return { item: () => null };
    }
  }
  class Canvas extends Element {
    constructor() {
      super('canvas');
      this.width = 200;
      this.height = 300;
      this.ctx = new Context(this);
    }
    getContext() {
      return this.ctx;
    }
  }
  class Context {
    constructor(canvas) {
      this.canvas = canvas;
      this.calls = [];
      this.globalAlpha = 1;
      this.globalCompositeOperation = 'source-over';
      this.fillStyle = '#00aabb';
      this.shadowColor = 'rgba(0, 0, 0, 0)';
    }
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    }
    setTransform() {}
    beginPath() {}
    arc(...args) {
      this.calls.push(['arc', ...args]);
    }
    fill() {
      this.calls.push(['fill', this.fillStyle]);
    }
    fillRect(...args) {
      this.calls.push(['fillRect', this.fillStyle, ...args]);
    }
    clearRect() {}
    drawImage() {}
    putImageData() {}
  }
  const body = new Element('body');
  const root = new Element('html');
  body.isConnected = root.isConnected = true;
  const doc = {
    body,
    documentElement: root,
    createElement: (tag) => (tag === 'canvas' ? new Canvas() : new Element(tag)),
    createTextNode: (data) => ({ nodeType: 3, length: data.length, data }),
  };
  const globals = {
    window: { CanvasRenderingContext2D: Context },
    document: doc,
    innerWidth: 200,
    innerHeight: 300,
    HTMLCanvasElement: Canvas,
    HTMLImageElement: class {},
    getComputedStyle: (el) => ({
      backgroundColor: 'rgb(1,2,3)',
      backgroundImage: 'none',
      transform: 'none',
      ...el.style,
    }),
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  const canvas = new Canvas();
  body.append(canvas);
  return { canvas, body, root, ctx: canvas.ctx };
}

test('2D draw commands and DOM text redraw in isolation after the live scene changes', (t) => {
  const { ctx, root, body } = fixture(t);
  const driver = createState2D();
  ctx.fillRect(0, 0, 200, 300);
  ctx.beginPath();
  ctx.arc(20, 20, 5, 0, Math.PI * 2);
  ctx.fill();
  const label = document.createTextNode('points 5');
  body.append(label);
  const saved = driver.capture();
  assert.ok(saved.bytes > 0);
  ctx.fillStyle = '#ff2266';
  ctx.fillRect(0, 0, 200, 300);
  label.data = 'points 17';
  const before = ctx.calls.length;
  assert.equal(driver.show(saved.state), true);
  assert.equal(driver.active, true);
  assert.equal(driver.capture(), null);
  assert.equal(ctx.calls.length, before);
  const [copy, text] = root.children[0].shadow.firstChild.firstChild.children;
  assert.equal(text.data, 'points 5');
  assert.deepEqual(copy.ctx.calls, [
    ['fillRect', '#00aabb', 0, 0, 200, 300],
    ['arc', 20, 20, 5, 0, Math.PI * 2],
    ['fill', '#00aabb'],
  ]);
  assert.equal(driver.show(saved.state), true);
  assert.equal(root.children.length, 1);
  driver.leave();
  assert.equal(driver.active, false);
  assert.equal(driver.capture().state.body.children[0].drawing.ops.length, 1);
  assert.equal(label.data, 'points 17');
});

test('unsupported sources and budgets fall back until a full repaint, never leak form content', (t) => {
  const { ctx, body } = fixture(t);
  let enabled = true;
  const driver = createState2D({ enabled: () => enabled });
  assert.equal(driver.capture(), null);
  ctx.putImageData({});
  assert.equal(driver.capture(), null);
  ctx.clearRect(0, 0, 200, 300);
  for (let i = 0; i < 600; i++) ctx.fillRect(0, 0, 200, 35);
  assert.equal(driver.capture().state.body.children[0].drawing.ops.length, 1);
  for (let i = 0; i < 600; i++) ctx.fillRect(i % 80, 0, 25, 35);
  assert.equal(driver.capture(), null);
  ctx.fillRect(0, 0, 200, 300);
  assert.ok(driver.capture());
  enabled = false;
  ctx.fillRect(2, 2, 15, 22);
  enabled = true;
  assert.equal(driver.capture(), null);
  ctx.clearRect(0, 0, 200, 300);
  const input = document.createElement('input');
  input.value = 'secret';
  body.append(input);
  assert.equal(driver.capture(), null);
  input.style.display = 'none';
  assert.ok(driver.capture());
  assert.ok(!JSON.stringify(driver.capture()).includes('secret'));
});

test('static image references validate source identity, reject changed images and mutable canvases', (t) => {
  const { ctx, canvas } = fixture(t);
  const driver = createState2D();
  const image = Object.assign(new HTMLImageElement(), {
    currentSrc: 'data:image/png;base64,first',
    naturalWidth: 20,
    complete: true,
  });
  ctx.drawImage(image, 1, 2);
  const saved = driver.capture();
  assert.ok(saved);
  assert.ok(!JSON.stringify(saved).includes('base64'));
  assert.ok(driver.show(saved.state));
  image.currentSrc = 'data:image/png;base64,second';
  assert.equal(driver.show(saved.state), false);
  assert.equal(driver.active, false);
  ctx.drawImage(canvas, 0, 0);
  assert.equal(driver.capture(), null);
});
