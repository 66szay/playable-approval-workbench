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
      this.attributes = {};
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
    setAttribute(key, value) {
      this.attributes[key] = value;
    }
    getAttribute(key) {
      return this.attributes[key] ?? null;
    }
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
    createElementNS: (namespaceURI, tag) => Object.assign(new Element(tag), { namespaceURI }),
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

const svg = (tag) => document.createElementNS('http://www.w3.org/2000/svg', tag);

test('SVG geometry, static text and inherited paint survive without event or script replay', (t) => {
  const { ctx, body, root } = fixture(t);
  const driver = createState2D();
  ctx.fillRect(1, 2, 3, 4);
  const icon = svg('svg'),
    group = svg('g'),
    path = svg('path'),
    text = svg('text');
  icon.setAttribute('viewBox', '0 0 24 24');
  group.style.fill = 'rgb(10, 40, 80)';
  path.setAttribute('d', 'M4 10L12 16L22 6Z');
  path.setAttribute('onclick', 'privateHandler()');
  text.setAttribute('x', '3');
  text.append(document.createTextNode('5'));
  const script = svg('script');
  script.append(document.createTextNode('privateScript()'));
  group.append(path);
  group.append(text);
  icon.append(group);
  icon.append(script);
  body.append(icon);
  const saved = driver.capture();
  assert.ok(saved && !saved.approximate && saved.bytes <= 128 * 1024);
  assert.doesNotMatch(JSON.stringify(saved), /privateHandler|privateScript|onclick/);
  path.setAttribute('d', 'M0 0L10 10');
  text.firstChild.data = '7';
  assert.ok(driver.show(saved.state));
  const copy = root.children[0].shadow.firstChild.firstChild.children[1];
  assert.equal(copy.namespaceURI, icon.namespaceURI);
  assert.equal(copy.getAttribute('viewBox'), '0 0 24 24');
  assert.equal(copy.firstChild.style.fill, 'rgb(10, 40, 80)');
  assert.equal(copy.firstChild.firstChild.getAttribute('d'), 'M4 10L12 16L22 6Z');
  assert.equal(copy.firstChild.children[1].firstChild.data, '5');
  assert.equal(copy.children.length, 1);
});

test('external SVG, unsupported subtrees and oversized icons degrade locally without storing their content', (t) => {
  const { ctx, body } = fixture(t);
  const driver = createState2D();
  ctx.fillRect(0, 0, 20, 20);
  const icon = svg('svg');
  const image = svg('image'),
    style = svg('rect'),
    foreign = svg('foreignObject'),
    oversized = svg('path');
  image.setAttribute('href', 'https://example.invalid/private-image.png');
  style.style.fill = 'url("https://example.invalid/private-style.svg#x")';
  foreign.append(document.createTextNode('private-form'));
  oversized.setAttribute('d', 'M3 4'.repeat(4000));
  for (const child of [image, style, foreign, oversized]) icon.append(child);
  body.append(icon);
  const saved = driver.capture();
  assert.equal(saved.approximate, true);
  assert.ok(saved.bytes < 128 * 1024);
  assert.equal(saved.state.body.children[0].drawing.ops.length, 1);
  assert.doesNotMatch(JSON.stringify(saved), /private-|https:|foreignObject|href|M3 4/);
  assert.equal(driver.show(saved.state), true);
});

test('thumbnail redraw uses the saved canvas commands at reduced size without reading live pixels', async (t) => {
  const { ctx, canvas } = fixture(t);
  const driver = createState2D();
  canvas.getBoundingClientRect = () => ({ x: 0, y: 0, width: 200, height: 300 });
  ctx.fillRect(10, 20, 30, 40);
  const snap = driver.capture();
  ctx.fillRect(0, 0, 200, 300);
  const before = ctx.calls.length;
  canvas.getBoundingClientRect = () => {
    throw Error('live layout read');
  };
  const layers = [];
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      Object.assign(this, { width, height });
      this.calls = [];
      layers.push(this);
    }
    getContext() {
      return this;
    }
    fillRect(...args) {
      this.calls.push(['fillRect', ...args]);
    }
    drawImage() {}
    setTransform(...args) {
      this.calls.push(['setTransform', ...args]);
    }
    transferToImageBitmap() {
      return { width: this.width, height: this.height };
    }
  };
  t.after(() => delete globalThis.OffscreenCanvas);
  assert.deepEqual(await driver.preview(snap.state, 100, 150), { width: 100, height: 150 });
  assert.equal(ctx.calls.length, before);
  assert.deepEqual(layers[1].calls, [
    ['setTransform', 0.5, 0, 0, 0.5, 0, 0],
    ['fillRect', 10, 20, 30, 40],
  ]);
  assert.equal(await driver.preview(snap.state, 10000, 10000), null);
  assert.equal(driver.active, false);
});
