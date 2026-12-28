import test from 'node:test';
import assert from 'node:assert/strict';
import { createState2D } from '../../src/runtime/full/state-2d.js';
import { createDomAdapter } from '../../src/runtime/full/dom-adapter.js';
import { captureFrameIndex } from '../../src/runtime/full/frame-index.js';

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
    setTransform(...matrix) {
      this.base = matrix;
    }
    transform(...matrix) {
      this.calls.push(['transform', this.base, matrix]);
    }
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

test('manifest DOM saves only inline bitmap backgrounds, CSS grid precision and auto centering', (t) => {
  const { body, ctx } = fixture(t);
  const driver = createState2D();
  ctx.fillRect(0, 0, 200, 300);
  const inline = 'url("data:image/webp;base64,AAAA")';
  Object.assign(body.style, {
    backgroundImage: inline,
    marginLeft: '0px',
    width: '25.2812px',
    transform: 'matrix(1, 0, 0, 1, 152.344, 0)',
  });
  body.computedStyleMap = () => ({ get: () => ({ value: 'auto' }) });
  const saved = driver.capture('', true);
  const css = saved.state.body.style;
  assert.equal(css.marginLeft, 'auto');
  assert.equal(css.width, '25.28125px');
  assert.equal(css.transform, 'matrix(1, 0, 0, 1, 152.34375, 0)');
  assert.equal(driver.capture('', true).state.body.style, css);
  for (const value of [
    'url("https://example.invalid/x")',
    'url("data:image/svg+xml;base64,AAAA")',
    inline + ', url("file:///untrusted")',
  ]) {
    body.style.backgroundImage = value;
    assert.equal(driver.capture('', true), null);
  }
  assert.equal(css.backgroundImage, inline);
});

test('mixed background layers keep blend modes without admitting new image sources', (t) => {
  const { body, ctx } = fixture(t);
  const driver = createState2D();
  ctx.fillRect(0, 0, 200, 300);
  const image = 'url("data:image/webp;base64,' + 'A'.repeat(4096) + '")';
  const tint = 'linear-gradient(rgba(1, 2, 3, 0.2), rgb(6, 7, 8) 70%)';
  body.style.backgroundBlendMode = 'multiply, normal';
  for (const value of [tint + ', ' + image, image + ', ' + tint, image + ', ' + tint + ', ' + image]) {
    body.style.backgroundImage = value;
    const saved = driver.capture('', true);
    assert.equal(saved.state.body.style.backgroundImage, value);
    assert.equal(saved.state.body.style.backgroundBlendMode, 'multiply, normal');
  }
  for (const layer of [
    'url("https://example.invalid/image")', 'url("data:image/svg+xml;base64,AAAA")',
    'image-set("x" 1x)', 'linear-gradient(red, url("file:///x"))', 'paint(x)',
    'linear-gradient(var(--x), red)', 'linear-gradient(red, blue) trailing', '',
  ]) {
    body.style.backgroundImage = image + ', ' + layer;
    assert.equal(driver.capture('', true), null);
  }
});

function editing(t) {
  const f = fixture(t);
  const { body, canvas } = f;
  // The fixture has an untransformed viewport and square CSS axes, but a
  // high-DPI canvas stretched differently on the two axes.
  globalThis.DOMMatrix = class {
    m11 = 1;
    m22 = 1;
    m12 = 0;
    m13 = 0;
    m21 = 0;
    m23 = 0;
    rotate() {
      return this;
    }
    transformPoint(p) {
      return p;
    }
  };
  globalThis.DOMPoint = class {
    constructor(x, y) {
      Object.assign(this, { x, y });
    }
  };
  globalThis.NodeFilter = { SHOW_ELEMENT: 1 };
  t.after(() => {
    delete globalThis.NodeFilter;
    delete globalThis.DOMMatrix;
    delete globalThis.DOMPoint;
  });
  const proto = Object.getPrototypeOf(body);
  Object.defineProperty(proto, 'tagName', {
    get() {
      return this.localName.toUpperCase();
    },
  });
  proto.getBoundingClientRect = function () {
    const [x, y] = this.pose?.position || [0, 0];
    return { x, y, width: parseFloat(this.style.width) || 20, height: parseFloat(this.style.height) || 10 };
  };
  canvas.style = { width: '100px', height: '100px', transformOrigin: '50px 50px' };
  const icon = svg('svg'),
    shape = svg('rect');
  icon.append(shape);
  body.append(icon);
  body.append(document.createElement('button'));
  document.createTreeWalker = () => {
    const list = [canvas, icon, shape, body.children[2]];
    for (const item of list) item.parentElement = item === shape ? icon : body;
    return { nextNode: () => list.shift() };
  };
  const layout = (window.__reviewDOMLayout = {
    edits: new WeakMap(),
    domVisibility: (el) => ({ visible: !el.hidden, localVisible: !el.hidden, hiddenByParent: false }),
    visibilityFields: (s) => s,
    setDomVisible: (el, value) => (el.hidden = !value),
    transformDom: (el, values) => (el.pose = values),
  });
  const active = createDomAdapter(layout);
  const driver = createState2D();
  const sample = () => {
    const index = captureFrameIndex({ kind: 'dom', active }, { width: 200, height: 300 });
    return driver.capture(JSON.stringify(index)).state;
  };
  return { ...f, driver, sample, shape, button: body.children[2], id: active.idFor };
}

test('2D edits target only the displayed DOM / SVG copies and replace the entire prior edit set', (t) => {
  const { driver, sample, ctx, id, shape, button, root } = editing(t);
  ctx.fillRect(1, 2, 3, 4);
  const state = sample();
  const original = JSON.stringify(state);
  const iconId = id(shape),
    buttonId = id(button);
  assert.equal(driver.show(state), true);
  const [, copy, token] = root.firstChild.shadow.firstChild.firstChild.children;
  assert.ok(driver.editableIds().includes(iconId));
  const change = [
    { id: iconId, position: [15, 25, 0], rotation: [0, 0, 90] },
    { id: buttonId, localVisible: false },
  ];
  const { nodes } = driver.edit(change);
  assert.deepEqual(nodes.find((n) => n.id === iconId).bounds, { x: 15, y: 25, w: 20, h: 10 });
  assert.equal(nodes.find((n) => n.id === buttonId).visible, false);
  assert.equal(token.hidden, true);
  assert.equal(copy.firstChild.pose.rotation[2], 90);
  assert.equal(copy.firstChild.style.transformOrigin, 'center');
  assert.equal(driver.edit([{ id: iconId, position: [NaN, 0, 0] }]), false);
  assert.equal(driver.edit([{ id: 'unknown' }]), false);
  assert.equal(token.hidden, true);
  driver.edit([{ id: iconId, scale: [2, 3, 1] }]);
  assert.deepEqual(copy.firstChild.pose.position, [0, 0, 0]);
  assert.deepEqual(copy.firstChild.pose.scale, [2, 3, 1]);
  assert.equal(token.hidden, false);
  driver.edit([]);
  assert.deepEqual(copy.firstChild.pose.scale, [1, 1, 1]);
  assert.equal(JSON.stringify(state), original);
  assert.equal(button.hidden, undefined);
  assert.equal(shape.pose, undefined);
  driver.leave();
  assert.deepEqual(driver.editableIds(), []);
  assert.equal(driver.edit(change), false);
});

test('canvas edits use the actual draw id, survive a later clear and update CSS hit bounds', (t) => {
  const { driver, sample, ctx, canvas, id, root } = editing(t);
  ctx.fillRect(0, 0, 200, 300);
  ctx.fillRect(20, 60, 40, 30);
  ctx.beginPath();
  ctx.arc(130, 150, 10, 0, 2 * Math.PI);
  ctx.fill();
  const state = sample();
  ctx.clearRect(0, 0, 200, 300);
  ctx.fillRect(20, 60, 40, 30);
  const later = sample();
  const count = ctx.calls.length;
  assert.ok(driver.show(state));
  const drawIds = () => driver.editableIds().filter((key) => key.startsWith('draw:'));
  assert.deepEqual(drawIds(), ['draw:1', 'draw:2']);
  const copy = root.firstChild.shadow.firstChild.firstChild.firstChild.ctx;
  copy.calls.length = 0;
  const { nodes } = driver.edit([
    { id: 'draw:1', position: [20, 10, 0], rotation: [0, 0, 90], scale: [1.5, 2, 1] },
    { id: 'draw:2', localVisible: false },
  ]);
  assert.deepEqual(
    copy.calls.map((c) => c[0]),
    ['fillRect', 'transform', 'fillRect'],
  );
  assert.deepEqual(
    copy.calls[1][1].map((n) => +n.toFixed(6)),
    [0, 2.25, -1.333333, 0, 180, 15],
  );
  assert.deepEqual(nodes.find((n) => n.id === 'draw:1').bounds, { x: 30, y: 20, w: 20, h: 30 });
  assert.equal(nodes.find((n) => n.id === 'draw:2').visible, false);
  copy.calls.length = 0;
  driver.edit([{ id: 'draw:2', position: [3, 4, 0] }]);
  assert.deepEqual(
    copy.calls.map((c) => c[0]),
    ['fillRect', 'fillRect', 'transform', 'arc', 'transform', 'fill'],
  );
  assert.deepEqual(copy.calls[2][1], [1, 0, -0, 1, 6, 12]);
  const hidden = driver.edit([{ id: id(canvas), localVisible: false }]);
  assert.ok(hidden.nodes.find((n) => n.id === 'draw:1').hiddenByParent);
  const reset = driver.edit([]);
  assert.deepEqual(reset.nodes.find((n) => n.id === 'draw:1').bounds, { x: 10, y: 20, w: 20, h: 10 });
  assert.equal(ctx.calls.length, count);
  assert.ok(driver.show(later));
  assert.deepEqual(drawIds(), ['draw:3']);
  assert.equal(driver.edit([{ id: 'draw:1', localVisible: false }]), false);
});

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
