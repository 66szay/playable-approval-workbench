import test from 'node:test';
import assert from 'node:assert/strict';
import {
  captureFrameIndex,
  createIndexSampler,
  sanitizeFrameNode,
} from '../../src/runtime/full/frame-index.js';
import { createCustomAdapter } from '../../src/runtime/full/custom-adapter.js';
import { createCanvasPicks } from '../../src/runtime/full/canvas-picks.js';
import { createDomAdapter } from '../../src/runtime/full/dom-adapter.js';

const viewport = { width: 300, height: 600 };
const bounds = { x: 25, y: 120, w: 35, h: 50 };

test('slow object sampling backs off only on replayable intermediate frames', () => {
  let t = 0;
  const capture = createIndexSampler(
    () => t,
    () => {
      t += 10;
      return { t };
    },
  );
  assert.ok(capture({ replay: true }));
  t += 80;
  assert.equal(capture({ replay: true }), undefined);
  assert.ok(capture({ replay: true }, true));
  assert.ok(capture({ replay: true, stop: true }));
  assert.ok(capture({ replay: false }));
  t += 401;
  assert.ok(capture({ replay: true }));
});

test('historical nodes copy inspector data, only opt-in scalar state and no scene handles', () => {
  const source = {
    id: 0,
    name: 'Sprite',
    path: 'Root/Sprite',
    position: [1, 2, 3],
    worldPosition: [4, 5, 6],
    rotation: [NaN, 0, 0],
    bounds: { ...bounds },
    scripts: ['Move'],
    components: ['Sprite', { game: true }],
    instance: { batch: 1, index: 3, total: 5 },
    lens: { key: 'fov', value: 55 },
    reviewState: {
      points: 123,
      ready: false,
      level: 'camp',
      token: 'secret',
      _private: true,
      nested: { secret: 'hello' },
      bad: Infinity,
      get evaluate() {
        throw Error('getter executed');
      },
    },
    html: 'secret',
    gizmo: {},
  };
  source.parent = source;
  const saved = sanitizeFrameNode(source);
  source.position[0] = 88;
  source.bounds.x = 0;
  source.reviewState.points = 0;
  source.components[0] = 'Other';
  source.instance.index = 5;
  assert.deepEqual(saved, {
    id: 0,
    name: 'Sprite',
    path: 'Root/Sprite',
    visible: true,
    kind: 'node',
    position: [1, 2, 3],
    worldPosition: [4, 5, 6],
    bounds,
    scripts: ['Move'],
    components: ['Sprite'],
    lens: { key: 'fov', value: 55 },
    instance: { batch: 1, index: 3, total: 5 },
    reviewState: { points: 123, ready: false, level: 'camp' },
  });
  assert.equal(sanitizeFrameNode({ id: {} }), null);
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['field' + i, 'x'.repeat(200)]));
  const node = sanitizeFrameNode({ id: 1, reviewState: many });
  assert.equal(Object.keys(node.reviewState).length, 12);
  assert.equal(node.reviewState.field0.length, 96);
  assert.equal(node.bounds, undefined);
});

test('a custom 2D overlay retains hidden and offscreen hierarchy without hit bounds', () => {
  let calls = 0;
  const items = [
    { id: 'background', localVisible: true, bounds },
    { id: 'closed', localVisible: false, bounds },
    { id: 'child', localVisible: true, parentId: 'closed', bounds },
    { id: 'offscreen', localVisible: true, bounds: { ...bounds, x: 300 } },
    { id: 'button', localVisible: true, bounds },
  ];
  const active = createCustomAdapter({
    nodes: () => {
      calls++;
      return items;
    },
    inspect: (id) => items.find((entry) => entry.id === id),
  });
  const scene = { kind: 'custom', worldAvailable: true, active };
  const result = captureFrameIndex(scene, viewport);
  assert.equal(calls, 1);
  assert.deepEqual(
    result.nodes.map((n) => n.id),
    ['background', 'closed', 'child', 'offscreen', 'button'],
  );
  assert.deepEqual(
    result.nodes.filter((n) => n.bounds).map((n) => n.id),
    ['background', 'button'],
  );
  assert.equal(result.nodes[2].parentId, 'closed');
  assert.equal(result.nodes[2].visible, false);
  assert.equal(result.nodes[2].hiddenByParent, true);
  assert.equal(result.nodes[3].visible, true);
  assert.deepEqual(
    result.nodes.map((n) => n.treeOrder),
    [0, 1, 2, 3, 4],
  );
  assert.equal(result.partial, false);
  assert.equal(captureFrameIndex({ ...scene, kind: 'dom' }, viewport), null);
  assert.equal(captureFrameIndex({ ...scene, kind: 'cocos' }, viewport), null);
  assert.equal(calls, 1);
});

test('the foreground object keeps its ancestor chain through count and payload limits', () => {
  const entries = [
    { id: 0, name: 'Board', localVisible: true, scripts: ['BoardController'], position: [0, 0, 0] },
    { id: 1, name: 'Layer', parentId: 0, localVisible: true },
    ...Array.from({ length: 95 }, (_, i) => ({
      id: i + 2,
      parentId: 1,
      name: 'Label'.repeat(10),
      localVisible: true,
      bounds,
    })),
    { id: 'hero', name: 'Hero', parentId: 1, localVisible: true, bounds },
  ];
  const active = createCustomAdapter({ nodes: () => entries, inspect: () => null });
  const saved = captureFrameIndex({ kind: 'custom', active }, viewport);
  assert.equal(saved.partial, true);
  assert.ok(saved.nodes.length <= 64 && JSON.stringify(saved).length * 2 <= 32768);
  assert.equal(saved.nodes[0].id, 0);
  assert.deepEqual(saved.nodes[0].scripts, ['BoardController']);
  assert.equal(saved.nodes[1].parentId, 0);
  assert.equal(saved.nodes.at(-1).id, 'hero');
  assert.equal(saved.nodes.at(-1).path, 'Board/Layer/Hero');
  for (const node of saved.nodes.slice(2)) assert.equal(node.parentId, 1);
});

test('DOM history preserves the original hierarchy, independent of z-index and the live index', (t) => {
  function make(id, parentElement, zIndex = 'auto', visible = true) {
    return {
      id,
      parentElement,
      localName: parentElement ? 'div' : 'body',
      tagName: parentElement ? 'DIV' : 'BODY',
      visible,
      style: { zIndex, transform: 'none' },
      scripts: [],
      getAttribute() {
        return null;
      },
      getBoundingClientRect() {
        return { x: 10, y: 15, width: 100, height: 120 };
      },
    };
  }
  const body = make('body');
  const group = make('group', body);
  const front = make('front', group, '6');
  front.scripts = ['click'];
  const back = make('back', group, '3');
  const hidden = make('hidden', group, 'auto', false);
  back.style.pointerEvents = 'none';
  const items = [group, front, back, hidden];
  body.getElementsByTagName = () => ({ item: () => null });
  const globals = {
    window: { reviewDOMScripts: (el) => el.scripts },
    document: {
      body,
      createTreeWalker: () => {
        let i = 0;
        return { nextNode: () => items[i++] };
      },
    },
    NodeFilter: { SHOW_ELEMENT: 1 },
    getComputedStyle: (el) => el.style,
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
  });
  const edits = new WeakMap([[hidden, { current: { position: [15, 20, 0] } }]]);
  const active = createDomAdapter({
    edits,
    domVisibility: (el) => ({ visible: el.visible, localVisible: el.visible, hiddenByParent: false }),
    visibilityFields: (s) => s,
  });
  const scene = { kind: 'dom', active };
  const original = active.idFor(front);
  const sample = captureFrameIndex(scene, viewport);
  const root = sample.nodes.find((n) => n.name === 'body#body');
  const parent = sample.nodes.find((n) => n.name === 'div#group');
  const last = sample.nodes.at(-1);
  assert.equal(root.bounds, undefined);
  assert.equal(parent.parentId, root.id);
  assert.equal(last.id, original);
  assert.equal(last.parentId, parent.id);
  assert.equal(active.elementFor(parent.id), undefined);
  assert.equal(active.elementFor(last.id), front);
  const children = sample.nodes
    .filter((n) => n.parentId === parent.id)
    .sort((a, b) => a.treeOrder - b.treeOrder);
  assert.deepEqual(
    children.map((n) => n.name),
    ['div#front', 'div#back', 'div#hidden'],
  );
  assert.equal(children[2].visible, false);
  assert.equal(children[2].bounds, undefined);
  assert.equal(children[1].passThrough, true);
  front.scripts.length = 0;
  edits.get(hidden).current.position[0] = 100;
  assert.deepEqual(last.scripts, ['click']);
  assert.deepEqual(children[2].position, [15, 20, 0]);
});

test('through picks follow CSS hit order under an overlay, including obscured 3D canvas objects', (t) => {
  const body = { contains: (el) => el !== document.documentElement };
  const group = { parentElement: body };
  const cover = { parentElement: group };
  const hidden = { parentElement: group, hidden: true };
  const canvas = { parentElement: group, tagName: 'CANVAS' };
  globalThis.document = {
    body,
    documentElement: {},
    elementFromPoint: () => cover,
    elementsFromPoint: () => [cover, cover, group, hidden, canvas, body, document.documentElement],
  };
  globalThis.window = {};
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const active = createDomAdapter({ domVisibility: (el) => ({ visible: !el.hidden }) });
  const top = active.idFor(cover), base = active.idFor(canvas);
  assert.equal(active.pick(1, 1), top);
  assert.deepEqual(active.pickAll(1, 1), [top, base]);
  assert.deepEqual(active.pickAll(1, 1, true), [top, active.idFor(group), base]);
  active.useWorldObjects(() => ({ canvas, pickAll: () => ['near', 'far', 'near'] }));
  assert.deepEqual(active.pickAll(1, 1), [top, 'near', 'far']);
  active.useWorldObjects(() => ({ canvas, pick: () => 0 }));
  assert.deepEqual(active.pickAll(1, 1), [top, 0]);
  assert.equal(active.pick(1, 1), top);
});

test('capture bounds foreground candidate count and payload and isolates broken adapters', () => {
  const scene = { kind: 'custom', active: {} };
  const capture = (node) => {
    scene.active.frameNodes = (visit) => {
      for (let id = 99; id >= 0; id--) if (!visit({ id, bounds, ...node })) return true;
    };
    return captureFrameIndex(scene, viewport);
  };
  const small = capture({});
  assert.equal(small.nodes.length, 64);
  assert.equal(small.nodes.at(-1).id, 99);
  assert.ok(small.partial);
  const large = capture({ name: 'x'.repeat(160), path: 'x'.repeat(1024) });
  assert.ok(large.partial && large.nodes.length < 64);
  assert.equal(large.nodes.at(-1).id, 99);
  assert.ok(JSON.stringify(large).length * 2 <= 32768);
  scene.active.frameNodes = () => {
    throw Error('game inspection failed');
  };
  assert.equal(captureFrameIndex(scene, viewport), null);
});

test('optional DOM projections preserve the same hit rows and never overflow the index', () => {
  const gizmo = {
    origin: [77.5, 120],
    moveAxes: [
      [0, 2],
      [-1.5, 0],
      [0, 0],
    ],
    scaleAxes: [
      [0, 2],
      [-1.5, 0],
      [0, 0],
    ],
    rotationRings: [
      null,
      null,
      [
        [0, 2],
        [-1.5, 0],
      ],
    ],
    element: 'do not retain',
  };
  function capture(project) {
    const active = {
      frameNodes(visit) {
        for (let i = 0; i < 80; i++) {
          const row = { id: i, kind: 'dom', path: 'group/'.repeat(16) + i, bounds };
          visit(row, row, { project });
        }
      },
    };
    return captureFrameIndex({ kind: 'dom', active }, viewport);
  }
  const plain = capture();
  const withHandles = capture(() => gizmo);
  assert.deepEqual(
    withHandles.nodes.map((n) => n.id),
    plain.nodes.map((n) => n.id),
  );
  const saved = sanitizeFrameNode(withHandles.nodes.at(-1));
  assert.deepEqual(saved.gizmo.moveAxes, gizmo.moveAxes);
  assert.deepEqual(saved.gizmo.origin, gizmo.origin);
  assert.equal(saved.gizmo.element, undefined);
  assert.ok(JSON.stringify(withHandles).length * 2 <= 32768);
  gizmo.moveAxes[0][0] = Infinity;
  assert.equal(saved.gizmo.moveAxes[0][0], 0);
  assert.equal(sanitizeFrameNode({ id: 'x', kind: 'dom', gizmo }).gizmo.moveAxes, undefined);
});

test('partial custom inspections inherit metadata and oversized lists skip inspection', () => {
  let calls = 0;
  const entries = [{ id: 'score', name: 'Points', localVisible: true, components: ['HUD'] }];
  const active = createCustomAdapter({
    nodes: () => entries,
    inspect() {
      calls++;
      return { bounds, reviewState: { score: 9 } };
    },
  });
  const scene = { kind: 'custom', active };
  const saved = captureFrameIndex(scene, viewport).nodes[0];
  assert.equal(saved.id, 'score');
  assert.equal(saved.name, 'Points');
  assert.deepEqual(saved.components, ['HUD']);
  assert.deepEqual(saved.reviewState, { score: 9 });
  entries.length = 193;
  assert.equal(captureFrameIndex(scene, viewport), null);
  assert.equal(calls, 1);
});

test('Canvas capture uses CSS bounds and draw order, independent of paused live inspector', (t) => {
  class Context {
    canvas = { isConnected: true, width: 600, height: 800 };
    globalAlpha = 1;
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    }
    fillRect() {}
    clearRect() {}
  }
  globalThis.window = { CanvasRenderingContext2D: Context };
  t.after(() => {
    delete globalThis.window;
  });
  const canvas = createCanvasPicks(() => ({ visible: true }));
  const ctx = new Context();
  const parent = { id: 'board', path: 'body/board', visible: true };
  const rect = { x: 10, y: 20, width: 300, height: 400 };
  const frameNodes = (visit) => canvas.frameNodes(ctx.canvas, parent, rect, visit);
  const sample = () => captureFrameIndex({ kind: 'dom', active: { frameNodes } }, viewport);
  ctx.fillRect(20, 40, 100, 80);
  ctx.fillRect(50, 60, 20, 30);
  const captured = sample();
  assert.deepEqual(
    captured.nodes.map((n) => n.id),
    ['draw:1', 'draw:2'],
  );
  assert.deepEqual(captured.nodes[1].bounds, { x: 35, y: 50, w: 10, h: 15 });
  assert.deepEqual(captured.nodes[1].position, [0, 0, 0]);
  assert.deepEqual(captured.nodes[1].rotation, [0, 0, 0]);
  assert.deepEqual(captured.nodes[1].scale, [1, 1, 1]);
  assert.deepEqual(
    captured.nodes.map((n) => n.parentId),
    ['board', 'board'],
  );
  assert.deepEqual(
    captured.nodes.map((n) => n.treeOrder),
    [0, 1],
  );
  assert.equal(canvas.active, false);
  ctx.clearRect(0, 0, 600, 800);
  assert.equal(sample(), null);
  assert.equal(captured.nodes.length, 2);
});

test('coincident 2D paints retain distinct colors, images and atlas regions, coalescing identical redraws', (t) => {
  class Context {
    canvas = {
      isConnected: true,
      width: 200,
      height: 200,
      getBoundingClientRect: () => ({ x: 5, y: 5, width: 100, height: 100 }),
    };
    globalAlpha = 1;
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    }
    fillRect() {}
    drawImage() {}
  }
  const ctx = new Context();
  globalThis.window = { CanvasRenderingContext2D: Context };
  globalThis.document = { querySelectorAll: () => [ctx.canvas] };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });
  const picker = createCanvasPicks(() => ({ visible: true }));
  const atlas = {};
  const rect = [10, 10, 20, 20];
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(...rect);
  ctx.fillStyle = '#0000ff';
  ctx.fillRect(...rect);
  ctx.fillRect(...rect);
  ctx.drawImage({}, ...rect);
  ctx.drawImage(atlas, 0, 0, 16, 16, ...rect);
  ctx.drawImage(atlas, 16, 0, 16, 16, ...rect);
  ctx.drawImage(atlas, 16, 0, 16, 16, ...rect);
  picker.pause(true);
  picker.append(ctx.canvas, { id: 'canvas', visible: true }, [], 100);
  assert.equal(picker.pick(ctx.canvas, 11, 11), 'draw:7');
  assert.deepEqual(picker.pickAll(ctx.canvas, 11, 11), ['draw:7', 'draw:5', 'draw:4', 'draw:3', 'draw:1']);
  assert.deepEqual(picker.pickAll(ctx.canvas, 20, 20), []);
  picker.pause(false);
  assert.deepEqual(picker.pickAll(ctx.canvas, 11, 11), []);
});
