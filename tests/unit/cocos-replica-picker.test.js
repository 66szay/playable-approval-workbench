import test from 'node:test';
import assert from 'node:assert/strict';

class Vec3 {
  constructor(x = 0, y = 0, z = 0) {
    Object.assign(this, { x, y, z });
  }
  clone() {
    return new Vec3(this.x, this.y, this.z);
  }
  length() {
    return Math.hypot(this.x, this.y, this.z);
  }
  normalize() {
    const d = this.length() || 1;
    return new Vec3(this.x / d, this.y / d, this.z / d);
  }
  static scaleAndAdd(out, a, b, k) {
    for (const key of ['x', 'y', 'z']) out[key] = a[key] + b[key] * k;
    return out;
  }
  static add(out, a, b) {
    return Vec3.scaleAndAdd(out, a, b, 1);
  }
  static cross(out, a, b) {
    out.x = a.y * b.z - a.z * b.y;
    out.y = a.z * b.x - a.x * b.z;
    out.z = a.x * b.y - a.y * b.x;
    return out;
  }
  static transformQuat(out, v) {
    return Object.assign(out, v);
  }
}

let serial = 0;
async function fixture(t) {
  // Orthographic test scene. Only zero-rotation nodes are needed here.
  class Quat {
    static fromEuler(out, x, y, z) {
      return Object.assign(out, { x, y, z, w: 1 });
    }
    static invert(out, q) {
      return Object.assign(out, q);
    }
    static multiply(out, q) {
      return Object.assign(out, q);
    }
  }
  const camera = {
    node: { activeInHierarchy: true },
    enabledInHierarchy: true,
    visibility: 1,
    camera: { width: 128, height: 128, window: { swapchain: true } },
    rect: { x: 0, y: 0, width: 1, height: 1 },
    worldToScreen: (p) => new Vec3(p.x, p.y, 0.5),
    screenPointToRay: (x, y) => ({ o: new Vec3(x, y), d: new Vec3(0, 0, 1) }),
  };
  const models = [];
  const scene = { ...makeNode('scene'), getComponentsInChildren: () => [camera], renderScene: { models } };
  const director = { getScene: () => scene, root: { device: {} }, isPaused: () => true, pause() {} };
  const rect = { left: 0, top: 0, right: 128, bottom: 128, width: 128, height: 128 };
  const canvas = { ...rect, style: {}, getBoundingClientRect: () => rect };
  globalThis.innerWidth = globalThis.innerHeight = 128;
  globalThis.window = {
    cc: {
      director,
      game: { canvas },
      Vec2: Vec3,
      Vec3,
      Quat,
      geometry: { intersect: { rayAABB: (_ray, bound) => bound.depth } },
    },
  };
  t.after(() => {
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
    delete globalThis.window;
  });
  await import(`../../src/runtime/adapters/cocos.js?replica=${++serial}`);
  window.reviewCocos.pause(true);
  return { create: window.reviewCocos.createHistoryPicker, models, camera, scene };
}

function makeNode(uuid, x = 48) {
  return {
    uuid,
    name: uuid,
    layer: 1,
    isValid: true,
    active: true,
    activeInHierarchy: true,
    children: [],
    components: [],
    position: new Vec3(5, 6),
    worldPosition: new Vec3(x, 64),
    scale: new Vec3(1, 1, 1),
    eulerAngles: new Vec3(),
    worldRotation: { w: 1 },
    getComponent(key) {
      return key === 'cc.UITransform' ? this.ui : null;
    },
  };
}

function sprite(uuid, x) {
  const node = makeNode(uuid, x);
  node._uiProps = { uiComp: { enabledInHierarchy: true, spriteFrame: {} } };
  node.ui = {
    width: 32,
    height: 32,
    anchorPoint: { x: 0.5, y: 0.5 },
    convertToWorldSpaceAR: (v) => Vec3.scaleAndAdd(new Vec3(), node.worldPosition, v, 1),
    hitTest: (p) => Math.abs(p.x - node.worldPosition.x) < 16 && Math.abs(p.y - 64) < 16,
  };
  return node;
}

function row(id, original) {
  const data = Object.freeze({
    id,
    name: id,
    parentId: 'old-root',
    path: 'scene/old-root/' + id,
    active: true,
    visible: true,
    localVisible: true,
    hiddenByParent: false,
  });
  return { node: { deref: () => original }, label: { data } };
}

test('live pick-through respects camera priority, UI paint order, mesh depth and visibility', async (t) => {
  const { scene, camera, models } = await fixture(t);
  const overlay = sprite('overlay'),
    hud = sprite('hud'),
    label = sprite('label'),
    empty = sprite('empty'),
    hidden = sprite('hidden'),
    inactive = sprite('inactive');
  camera.priority = 0;
  camera.worldToScreen = ({ z }) => ({ z: z / 10 });
  scene.getComponentsInChildren = () => [camera, { ...camera, priority: 1, visibility: 2 }];
  overlay.layer = 2;
  empty._uiProps.uiComp.string = '';
  hidden._uiProps.opacity = 0;
  inactive.activeInHierarchy = false;
  scene.children.push(overlay, hud, label, empty, hidden, inactive);
  const near = makeNode('near');
  for (const [node, depth] of [
    [makeNode('far'), 8],
    [near, 9],
    [near, 3],
    [inactive, 5],
    [makeNode('clipped'), 12],
  ])
    models.push({ node, worldBounds: { depth }, enabled: true });
  const engine = window.reviewCocos;
  assert.equal(engine.pick(48, 64), 'overlay');
  assert.deepEqual(engine.pickAll(48, 64), ['overlay', 'label', 'hud', 'near', 'far']);
  assert.deepEqual(engine.pickAll(48, 64, true), engine.pickAll(48, 64));
  assert.deepEqual(engine.pickAll(100, 64), ['near', 'far']);
  assert.deepEqual(engine.pickAll(-1, 64), []);
  assert.deepEqual(engine.pickAll(NaN, 64), []);
});

test('editor camera compares world UI planes with meshes on the same ray', async (t) => {
  const { scene, camera, models } = await fixture(t);
  const panel = sprite('panel');
  panel.worldPosition.z = 4;
  panel.ui.convertToNodeSpaceAR = (v) => Vec3.scaleAndAdd(new Vec3(), v, panel.worldPosition, -1);
  scene.children.push(panel);
  models.push(
    { node: makeNode('back'), worldBounds: { depth: 7 }, enabled: true },
    { node: makeNode('front'), worldBounds: { depth: 2 }, enabled: true },
  );
  window.cc.Director = { EVENT_AFTER_DRAW: 'draw' };
  window.cc.director.on = () => {};
  window.createReviewWorldCamera = () => ({ observer: camera });
  const engine = window.reviewCocos;
  assert.ok(engine.attach());
  const point = { action: 'pick', u: 48 / 128, v: 0.5 };
  assert.equal(engine.worldCommand(point), 'front');
  assert.deepEqual(engine.worldCommand({ ...point, all: true }), ['front', 'panel', 'back']);
});

test('replica UI picks use recorded IDs and masks, then reproject to the edited replica', async (t) => {
  const { create } = await fixture(t);
  const back = sprite('back'),
    replica = sprite('temporary');
  const rows = [row('missing'), row('back', back), row('icon')];
  const mask = new Uint16Array(16).fill(0x00ff); // Only the left half is opaque.
  const hits = [{ i: 2, bounds: { x: 32, y: 48, w: 32, h: 32 }, mask }];
  const copies = new Map([[rows[2].node, replica]]);
  const picker = create(rows, hits, false, new Set([rows[0].node]), copies);
  assert.deepEqual(
    picker.nodes().map((n) => n.id),
    ['back', 'icon'],
  );
  assert.equal(picker.inspect('temporary'), null);
  const item = picker(40, 64);
  assert.equal(item.id, 'icon');
  assert.equal(item.parentId, 'old-root');
  assert.equal(item.path, 'scene/old-root/icon');
  assert.deepEqual(item.gizmo.origin, [48, 64]);
  assert.equal(picker(56, 64).id, 'back');
  assert.deepEqual(picker.pickAll(40, 64).map((n) => n.id), ['icon', 'back']);
  assert.deepEqual(picker.pickAll(56, 64).map((n) => n.id), ['back']);
  replica.worldPosition.x = 96;
  const moved = create(rows, hits, true, null, copies);
  assert.equal(moved(40, 64).id, 'back');
  assert.equal(moved(104, 64), null);
  assert.equal(moved(88, 64).id, 'icon');
  assert.deepEqual(moved.pickAll(40, 64).map((n) => n.id), ['back']);
  assert.deepEqual(moved.pickAll(88, 64).map((n) => n.id), ['icon']);
  assert.deepEqual(moved.inspect('icon').bounds, { x: 80, y: 48, w: 32, h: 32 });
  assert.deepEqual(moved.inspect('icon').gizmo.origin, [96, 64]);
  assert.equal(hits[0].bounds.x, 32);
  assert.equal(replica.uuid, 'temporary');
});

test('inactive replica rows remain inspectable but never clickable, skipped or invalid ones are excluded', async (t) => {
  const { create } = await fixture(t);
  const replica = sprite('replica');
  const rows = [row('icon', sprite('icon'))];
  const copies = new Map([[rows[0].node, replica]]);
  replica.activeInHierarchy = false;
  replica.parent = { activeInHierarchy: false };
  const hidden = create(rows, [], true, null, copies);
  assert.equal(hidden(48, 64), null);
  assert.equal(hidden.nodes()[0].visible, false);
  assert.equal(hidden.inspect('icon').hiddenByParent, true);
  assert.equal(hidden.inspect('icon').localVisible, true);
  assert.equal(hidden.inspect('icon').gizmo, undefined);
  assert.equal(rows[0].label.data.visible, true);
  replica.activeInHierarchy = true;
  const skipped = create(rows, [], false, new Set([rows[0].node]), copies);
  assert.deepEqual(skipped.nodes(), []);
  assert.equal(skipped(48, 64), null);
  const picker = create(rows, [], false, null, copies);
  assert.equal(picker(48, 64).id, 'icon');
  replica.isValid = false;
  assert.equal(picker(48, 64), null);
  assert.equal(picker.inspect('icon'), null);
  assert.deepEqual(create(rows, [], false, null, copies).nodes(), []);
});

test('replica meshes use object identity before depth sorting and preserve original labels', async (t) => {
  const { create, models } = await fixture(t);
  const original = makeNode('actor', 111),
    replica = makeNode('copy', 54),
    back = makeNode('back', 32);
  for (const [node, depth] of [
    [original, 1],
    [makeNode('future'), 2],
    [replica, 3],
    [back, 5],
  ]) {
    const worldBounds = { depth, center: node.worldPosition, halfExtents: new Vec3(4, 8, 1) };
    const model = { node, worldBounds, enabled: true };
    node.components.push({ enabledInHierarchy: true, model });
    models.push(model);
  }
  const rows = [row('actor', original), row('back', back)];
  const copies = new Map([[rows[0].node, replica]]);
  const picker = create(rows, [], true, null, copies);
  const actor = picker(54, 64);
  assert.deepEqual(picker.pickAll(54, 64).map((n) => n.id), ['actor', 'back']);
  assert.equal(actor.id, 'actor');
  assert.equal(actor.name, 'actor');
  assert.deepEqual(actor.worldPosition, [54, 64, 0]);
  assert.deepEqual(actor.gizmo.origin, [54, 64]);
  assert.deepEqual(actor.bounds, { x: 50, y: 56, w: 8, h: 16 });
  const skipped = create(rows, [], true, new Set([rows[0].node]), copies);
  assert.equal(skipped(54, 64).id, 'back');
  assert.equal(create(rows, [], false)(54, 64).worldPosition[0], 111);
  window.reviewCocos.pause(false);
  assert.equal(picker(54, 64), null);
  assert.deepEqual(picker.pickAll(54, 64), []);
});
