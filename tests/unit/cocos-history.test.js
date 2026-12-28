import test from 'node:test';
import assert from 'node:assert/strict';
import { createCocosHistory } from '../../src/runtime/adapters/cocos-history.js';

function fixture(t) {
  class Camera {}
  class Label {}
  const vector = (x, y, z, w) => ({
    x,
    y,
    z,
    w,
    set(x, y, z, w) {
      Object.assign(this, { x, y, z, w });
    },
  });
  const node = (parent) => {
    const n = {
      parent,
      children: [],
      isValid: true,
      _active: true,
      _activeInHierarchy: true,
      get activeInHierarchy() {
        return this._activeInHierarchy;
      },
      get active() {
        return this._active;
      },
      set active(_) {
        throw Error('Unexpected lifecycle change');
      },
      _lpos: vector(0, 0, 0),
      _lrot: vector(0, 0, 0, 1),
      _lscale: vector(1, 1, 1),
      _hasChangedFlags: 0,
      _flagChangeVersion: 7,
      invalidateChildren(mask) {
        this._hasChangedFlags = mask;
      },
      getComponent() {
        return this.camera;
      },
    };
    parent?.children.push(n);
    return n;
  };
  const scene = node(),
    actor = node(scene),
    hud = node(scene),
    extra = node(scene);
  scene.renderScene = { models: [{ node: actor, enabled: true }] };
  const lens = (scene.camera = Object.assign(new Camera(), {
    projection: 0,
    orthoHeight: 7,
    fov: 45,
    near: 1,
    far: 120,
    visibility: 1,
    rect: { x: 0, y: 0, width: 1, height: 1 },
  }));
  const label = Object.assign(new Label(), {
    _string: '3',
    _renderFlag: true,
    _color: vector(1, 1, 1, 1),
    updateRenderer() {
      hud.emit('size-changed');
    },
  });
  label._color = {
    r: 1,
    g: 2,
    b: 3,
    a: 255,
    set(r, g, b, a) {
      Object.assign(this, { r, g, b, a });
    },
  };
  hud._uiProps = {
    _uiComp: label,
    localOpacity: 1,
    _uiTransformComp: { _contentSize: { width: 42, height: 18 } },
  };
  hud.emit = () => {
    throw Error('Unexpected UI event');
  };
  let picks = 0;
  const draws = [];
  const director = {
    paused: false,
    getScene: () => scene,
    isPaused() {
      return this.paused;
    },
    tick() {
      throw Error('No director ticks');
    },
    emit() {
      throw Error('Unexpected logic callback');
    },
    root: {
      _frameTime: 0.016,
      _frameCount: 9,
      frameMove(dt) {
        assert.equal(dt, 0);
        director.emit('before-render');
        this._frameTime = dt;
        this._frameCount++;
        draws.push([actor._lpos.x, lens.orthoHeight, label._string]);
      },
    },
  };
  globalThis.innerWidth = 320;
  globalThis.innerHeight = 640;
  globalThis.window = {
    cc: { director, Camera, Label, game: { canvas: { width: 640, height: 1280 } }, ENGINE_VERSION: '3.8.8' },
    reviewCocos: {
      ready: () => true,
      createHistoryPicker() {
        picks++;
        return (x, y) => ({ x, y, position: [actor._lpos.x, 0, 0] });
      },
    },
  };
  t.after(() => {
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
    delete globalThis.window;
  });
  return {
    history: createCocosHistory(),
    makeNode: node,
    director,
    scene,
    actor,
    hud,
    lens,
    label,
    extra,
    draws,
    picks: () => picks,
  };
}

test('paused Cocos previews share unchanged rows and restore the one original scene after multiple seeks', (t) => {
  const { history, director, scene, actor, hud, lens, label, extra, draws, picks } = fixture(t);
  const first = history.capture(),
    second = history.capture();
  assert.ok(second.bytes < first.bytes);
  assert.equal(first.state.rows[1], second.state.rows[1]);
  assert.equal(history.show(first.state), false);
  assert.equal(history.pick(2, 3), null);
  actor._lpos.x = 5;
  actor._lrot.w = 0.5;
  actor._lscale.y = 4;
  lens.orthoHeight = 10;
  hud._uiProps.localOpacity = 0.5;
  hud._uiProps._uiTransformComp._contentSize.width = 98;
  label._string = '7';
  label._color.r = 42;
  const moved = history.capture();
  assert.notEqual(first.state.rows[1], moved.state.rows[1]);
  actor._lpos.x = 14;
  lens.orthoHeight = 13;
  label._string = '9';
  extra._active = extra._activeInHierarchy = false;
  scene.renderScene.models.push({ node: hud, enabled: true });
  director.paused = true;
  assert.equal(history.show(first.state), true);
  assert.equal(history.active, true);
  assert.equal(history.capture(), null);
  assert.equal(extra._active, true);
  assert.equal(scene.renderScene.models[1].enabled, false);
  assert.equal(hud._uiProps._uiTransformComp._contentSize.width, 42);
  assert.equal(hud._uiProps.localOpacity, 1);
  assert.equal(label._color.r, 1);
  assert.equal(history.pick(2, 3).position[0], 0);
  assert.equal(history.pick(3, 4).x, 3);
  assert.equal(picks(), 1);
  assert.equal(history.show(moved.state), true);
  assert.equal(history.pick(2, 3).position[0], 5);
  assert.equal(picks(), 2);
  assert.ok(history.leave() && history.leave());
  assert.equal(history.active, false);
  assert.deepEqual(draws, [
    [0, 7, '3'],
    [5, 10, '7'],
    [14, 13, '9'],
  ]);
  assert.equal(actor._lrot.w, 0.5);
  assert.equal(actor._lscale.y, 4);
  assert.equal(actor._hasChangedFlags, 0);
  assert.equal(extra._active, false);
  assert.equal(scene.renderScene.models[1].enabled, true);
  assert.equal(hud._uiProps._uiTransformComp._contentSize.width, 98);
  assert.equal(hud._uiProps.localOpacity, 0.5);
  assert.equal(label._color.r, 42);
  assert.equal(director.root._frameCount, 9);
  assert.equal(director.root._frameTime, 0.016);
  assert.throws(() => director.emit(), /Unexpected logic/);
  assert.throws(() => hud.emit(), /Unexpected UI/);
});

test('Cocos rejects changed scenes, cameras, viewports and render errors without keeping a partial pose', (t) => {
  const { history, director, scene, actor, lens } = fixture(t);
  const { state } = history.capture();
  actor._lpos.x = 4;
  lens.orthoHeight = 17;
  director.paused = true;
  assert.equal(history.show(state), true);
  globalThis.innerWidth = 640;
  assert.equal(history.show(state), false);
  assert.equal(history.active, false);
  assert.equal(actor._lpos.x, 4);
  globalThis.innerWidth = 320;
  lens.projection = 1;
  assert.equal(history.show(state), false);
  lens.projection = 0;
  lens.rect.width = 0.5;
  assert.equal(history.show(state), false);
  lens.rect.width = 1;
  scene.camera = null;
  assert.equal(history.show(state), false);
  scene.camera = lens;
  assert.equal(actor._lpos.x, 4);
  assert.equal(lens.orthoHeight, 17);
  const draw = director.root.frameMove;
  director.root.frameMove = function () {
    this.frameMove = draw;
    throw Error('render');
  };
  assert.equal(history.show(state), false);
  assert.equal(actor._lpos.x, 4);
  assert.equal(lens.orthoHeight, 17);
  assert.equal(history.pick(1, 1), null);
  director.getScene = () => ({});
  assert.equal(history.show(state), false);
  window.cc.ENGINE_VERSION = '2.4.5';
  assert.equal(history.capture(), null);
});

let runtime = 0;
async function sceneFixture(t) {
  const f = fixture(t);
  const { director, scene, actor, extra, hud, label } = f;
  // Each fixture gets a separate paused flag and scene lookup cache, as it
  // would in its own preview iframe. Use the real history labels and reader.
  await import(`../../src/runtime/adapters/cocos.js?test=${++runtime}`);
  const cc = window.cc;
  cc.Quat = class {
    static fromEuler(q, x, y, z) {
      return Object.assign(q, { x, y, z, w: 1 });
    }
  };
  cc.game.canvas.style = {};
  cc.game.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 640 });
  director.root.device = {};
  director.pause = () => (director.paused = true);
  scene.getComponentsInChildren = () => [];
  label.enabledInHierarchy = true;
  function identify(name, node) {
    node.uuid = node.name = name;
    node.position = node._lpos;
    node.scale = node._lscale;
    node.eulerAngles = node._lrot;
    Object.defineProperty(node, 'worldPosition', {
      get: () => ({ x: (node.parent?.worldPosition.x || 0) + node._lpos.x, y: 0, z: 0 }),
    });
    return node;
  }
  for (const [name, node] of Object.entries({ scene, actor, extra, hud })) identify(name, node);
  return { ...f, add: (name, parent) => identify(name, f.makeNode(parent)) };
}

test('Cocos preview edits inherit visibility, refresh the picker and restore both baselines', async (t) => {
  const { history, director, scene, actor, extra } = await sceneFixture(t);
  scene.children.pop();
  actor.children.push(extra);
  extra.parent = actor;
  const pooled = { node: extra, enabled: true };
  scene.renderScene.models.push(pooled);
  actor._lpos.x = 2;
  extra._lpos.x = 5;
  const first = history.capture().state;
  actor._lpos.x = 11;
  const second = history.capture().state;
  actor._lpos.x = 19;
  window.reviewCocos.pause(true);
  assert.equal(history.edit([]), false);
  assert.equal(history.show(first), true);
  assert.deepEqual(history.inspect('extra').worldPosition, [7, 0, 0]);
  assert.equal(
    history.edit([{ id: 'actor', position: [9, 2, 4], rotation: [0, 0, 30], scale: [2, 1, 1] }]),
    true,
  );
  assert.deepEqual(history.inspect('extra').worldPosition, [14, 0, 0]);
  assert.deepEqual(history.inspect('actor').rotation, [0, 0, 30]);
  assert.deepEqual(history.inspect('actor').scale, [2, 1, 1]);
  assert.deepEqual(first.rows[1].position, [2, 0, 0]);
  assert.equal(history.edit([{ id: 'actor', localVisible: false }]), true);
  assert.deepEqual(history.inspect('actor').position, [2, 0, 0]);
  assert.equal(history.inspect('actor').localVisible, false);
  assert.equal(history.inspect('extra').localVisible, true);
  assert.equal(history.inspect('extra').hiddenByParent, true);
  assert.equal(history.nodes().find((n) => n.id === 'extra').visible, false);
  assert.equal(first.rows[2].label.data.visible, true);
  assert.equal(pooled.enabled, false);
  assert.equal(history.edit([{ id: 'extra', position: [1, NaN, 0] }]), false);
  assert.equal(history.edit([{ id: 'deleted', localVisible: false }]), false);
  assert.equal(pooled.enabled, false);
  assert.equal(history.edit([{ id: 'actor', localVisible: true }]), true);
  assert.equal(pooled.enabled, true);
  assert.equal(history.inspect('extra').visible, true);
  assert.equal(history.edit([{ id: 'actor', position: [4, 0, 0] }]), true);
  const draw = director.root.frameMove;
  director.root.frameMove = function () {
    this.frameMove = draw;
    throw Error('render');
  };
  assert.equal(history.edit([{ id: 'actor', position: [8, 0, 0] }]), false);
  assert.equal(history.inspect('actor').position[0], 4);
  assert.equal(history.edit([]), true);
  assert.equal(history.inspect('actor').position[0], 2);
  assert.equal(history.edit([{ id: 'extra', localVisible: false }]), true);
  assert.equal(history.show(second), true);
  assert.equal(history.inspect('actor').position[0], 11);
  assert.equal(history.inspect('extra').visible, true);
  assert.equal(history.edit([{ id: 'actor', localVisible: false, position: [22, 0, 0] }]), true);
  assert.equal(history.leave(), true);
  assert.equal(actor._lpos.x, 19);
  assert.equal(actor.activeInHierarchy, true);
  assert.equal(pooled.enabled, true);
  assert.equal(director.root._frameCount, 9);
  assert.equal(history.edit([]), false);
});

function assertPartial(history, state, stale, healthy) {
  assert.equal(history.show(state), true);
  assert.equal(history.active, true);
  assert.equal(history.partialCount, stale.length);
  const editable = history.editableIds();
  assert.ok(Array.isArray(editable));
  assert.ok(editable.includes(healthy));
  const nodes = history.nodes();
  for (const id of stale) {
    assert.ok(!editable.includes(id));
    const row = state.rows.find((r) => r.label.data.id === id);
    const label = nodes.find((n) => n.id === id);
    const detail = history.inspect(id);
    assert.equal(label.path, row.label.data.path);
    assert.equal(label.parentId, row.label.data.parentId);
    assert.equal(detail.id, id);
    assert.equal(detail.path, label.path);
    assert.deepEqual(detail.position, row.position);
    assert.deepEqual(detail.worldPosition, row.world);
    assert.deepEqual(detail.rotation, row.angles);
    assert.deepEqual(detail.scale, row.scale);
    assert.equal(detail.visible, row.visible);
  }
}

test('a surviving middle layer cannot displace the bottom of a deep partial recording', async (t) => {
  const { scene, add, history } = await sceneFixture(t);
  for (let i = 0; i < 40; ++i) add('layer-' + i, scene);
  const engine = window.reviewCocos;
  const create = engine.createHistoryPicker;
  engine.createHistoryPicker = (...args) => {
    const reader = create(...args);
    reader.pickAll = () => [reader.inspect('layer-1')];
    return reader;
  };
  engine.historyBounds = (rows) =>
    rows.flatMap(({ label }, i) =>
      label.data.id.startsWith('layer-')
        ? [{ i, layer: 0, ui: true, bounds: { x: 0, y: 0, w: 32, h: 32 } }]
        : [],
    );
  const { state } = history.capture();
  scene.children.pop().isValid = false;
  engine.pause(true);
  assertPartial(history, state, ['layer-39'], 'layer-0');
  const stack = history.pickOriginal(16, 16);
  assert.equal(stack.length, 32);
  assert.equal(stack[0].id, 'layer-39');
  assert.equal(stack.at(-1).id, 'layer-0');
  assert.deepEqual(history.pickAll(16, 16).map((node) => node.id), ['layer-1']);
  assert.equal(history.leave(), true);
});

test('destroyed Cocos rows remain recorded and cannot alias a same-name replacement or a later frame', async (t) => {
  const { history, actor, extra, scene, add, director } = await sceneFixture(t);
  actor._lpos.x = 3;
  extra._lpos.x = 5;
  const bounds = { x: 10, y: 12, w: 24, h: 16 };
  window.reviewCocos.historyBounds = (rows) =>
    ['actor', 'extra'].map((id) => ({
      i: rows.findIndex((r) => r.label.data.id === id),
      layer: 0,
      ui: id === 'extra',
      bounds,
    }));
  const early = history.capture().state;
  scene.children.pop();
  extra.isValid = false;
  extra._lpos.x = 83;
  const replacement = add('replacement', scene);
  replacement.name = extra.name;
  replacement._lpos.x = 37;
  actor._lpos.x = 10;
  const later = history.capture().state;
  actor._lpos.x = 17;
  window.reviewCocos.pause(true);
  assertPartial(history, early, ['extra'], 'actor');
  assert.deepEqual(
    history.pickOriginal(16, 16).map((n) => n.id),
    ['extra', 'actor'],
  );
  assert.deepEqual(history.inspect('extra').bounds, bounds);
  assert.equal(history.inspect('replacement'), null);
  assert.ok(!history.nodes().some((n) => n.id === 'replacement'));
  assert.equal(history.edit([{ id: 'actor', position: [9, 0, 0] }]), true);
  assert.equal(actor._lpos.x, 9);
  assert.notEqual(history.pick(16, 16)?.id, 'extra');
  // Reject a mixed packet atomically, preserving the last accepted preview.
  assert.equal(
    history.edit([
      { id: 'actor', position: [40, 0, 0] },
      { id: 'extra', localVisible: false },
    ]),
    false,
  );
  assert.equal(actor._lpos.x, 9);
  const draw = director.root.frameMove;
  director.root.frameMove = function () {
    this.frameMove = draw;
    throw Error('render');
  };
  assert.equal(history.edit([{ id: 'actor', position: [20, 0, 0] }]), false);
  assert.equal(actor._lpos.x, 9);
  assert.equal(history.inspect('extra').position[0], 5);
  assert.equal(extra._lpos.x, 83);
  assert.equal(replacement._lpos.x, 37);
  assert.equal(history.edit([]), true);
  assert.equal(actor._lpos.x, 3);
  assert.equal(history.show(later), true);
  assert.equal(history.partialCount, 0);
  assert.equal(history.inspect('extra'), null);
  assert.equal(history.inspect('replacement').position[0], 37);
  assert.equal(actor._lpos.x, 10);
  assertPartial(history, early, ['extra'], 'actor');
  assert.equal(history.leave(), true);
  assert.equal(actor._lpos.x, 17);
  assert.equal(replacement.activeInHierarchy, true);
  assert.equal(early.rows[1].position[0], 3);
});

test('an invalid Cocos child still pending removal from the live tree does not poison the backup', async (t) => {
  const { history, actor, extra } = await sceneFixture(t);
  const { state } = history.capture();
  extra.isValid = false;
  extra._lpos.x = 52;
  actor._lpos.x = 4;
  window.reviewCocos.pause(true);
  assertPartial(history, state, ['extra'], 'actor');
  assert.equal(history.edit([{ id: 'extra', position: [22, 0, 0] }]), false);
  assert.equal(extra._lpos.x, 52);
  assert.equal(actor._lpos.x, 0);
  assert.equal(history.leave(), true);
  assert.equal(actor._lpos.x, 4);
});

for (const change of ['disabled renderer', 'replaced sprite frame', 'replaced UI component']) {
  test(`Cocos keeps an unrelated mesh editable next to a ${change}`, async (t) => {
    const { history, actor, hud, label, add } = await sceneFixture(t);
    const props = hud._uiProps;
    const icon = add('icon', hud);
    icon._lpos.x = 4;
    hud._lpos.x = 3;
    label._renderEntity = { enabled: true };
    if (change === 'replaced sprite frame') label._spriteFrame = { name: 'before' };
    const { state } = history.capture();
    if (change === 'disabled renderer') label.enabledInHierarchy = false;
    if (change === 'replaced sprite frame') label._spriteFrame = { name: 'after' };
    if (change === 'replaced UI component') props._uiComp = { ...label };
    const live = props._uiComp;
    live._string = 'live';
    live.updateRenderer = () => assert.fail('An incompatible UI component must not be reassembled');
    hud._lpos.x = 77;
    actor._lpos.x = 31;
    window.reviewCocos.pause(true);
    assertPartial(history, state, ['hud'], 'actor');
    // Only the incompatible renderer is excluded. Keeping its recorded
    // transform places surviving children in their correct history space.
    assert.ok(history.editableIds().includes('icon'));
    assert.equal(history.inspect('icon').worldPosition[0], 7);
    assert.equal(
      history.edit([
        { id: 'actor', scale: [3, 2, 1] },
        { id: 'icon', position: [8, 0, 0] },
      ]),
      true,
    );
    assert.equal(history.edit([{ id: 'hud', localVisible: false }]), false);
    assert.equal(actor._lscale.x, 3);
    assert.equal(hud._lpos.x, 3);
    assert.equal(history.inspect('icon').worldPosition[0], 11);
    if (change !== 'disabled renderer') {
      assert.equal(live._renderFlag, false);
      assert.equal(live._renderEntity.enabled, false);
    }
    assert.equal(history.leave(), true);
    assert.equal(hud._lpos.x, 77);
    assert.equal(icon._lpos.x, 4);
    assert.equal(live._renderFlag, true);
    assert.equal(live._renderEntity.enabled, true);
    assert.equal(props._uiComp, live);
    assert.equal(live._string, 'live');
    if (change === 'replaced sprite frame') assert.equal(live._spriteFrame.name, 'after');
    if (change === 'disabled renderer') assert.equal(label.enabledInHierarchy, false);
    assert.equal(hud.activeInHierarchy, true);
    assert.equal(actor._lscale.x, 1);
    assert.equal(actor._lpos.x, 31);
  });
}

test('an unreadable live UI resource only excludes its owner, including on the next seek', async (t) => {
  const { history, label, actor, hud } = await sceneFixture(t);
  const early = history.capture().state;
  Object.defineProperty(label, '_spriteFrame', {
    get() {
      throw Error('released');
    },
  });
  const later = history.capture().state;
  actor._lpos.x = 7;
  window.reviewCocos.pause(true);
  for (const sample of [early, later]) {
    assertPartial(history, sample, ['hud'], 'actor');
    assert.equal(history.edit([{ id: 'actor', position: [3, 1, 2] }]), true);
    assert.equal(actor._lpos.x, 3);
    assert.equal(history.inspect('hud').id, hud.uuid);
  }
  assert.equal(history.leave(), true);
  assert.equal(actor._lpos.x, 7);
  assert.equal(label._renderFlag, true);
});

test('reparenting invalidates the recorded Cocos subtree even when a descendant keeps its direct parent', async (t) => {
  const { history, scene, actor, hud, extra, add } = await sceneFixture(t);
  const child = add('child', extra);
  extra._lpos.x = 2;
  child._lpos.x = 6;
  const { state } = history.capture();
  scene.children.pop();
  hud.children.push(extra);
  extra.parent = hud;
  extra._lpos.x = 50;
  child._lpos.x = 40;
  window.reviewCocos.pause(true);
  assertPartial(history, state, ['extra', 'child'], 'actor');
  assert.equal(history.inspect('child').worldPosition[0], 8);
  assert.equal(history.edit([{ id: 'actor', position: [3, 0, 0] }]), true);
  assert.equal(history.edit([{ id: 'child', position: [8, 0, 0] }]), false);
  assert.equal(actor._lpos.x, 3);
  assert.equal(extra._lpos.x, 50);
  assert.equal(child._lpos.x, 40);
  assert.equal(history.leave(), true);
  assert.equal(extra.parent, hud);
  assert.equal(child.parent, extra);
  assert.equal(actor._lpos.x, 0);
});

for (const change of ['missing', 'rebound', 'replaced submodel', 'replaced mesh', 'replaced pass']) {
  test(`Cocos rejects edits to a stale model binding (${change})`, async (t) => {
    const { history, scene, actor, hud, add } = await sceneFixture(t);
    const { models } = scene.renderScene;
    const model = models[0];
    const piece = { subMesh: {}, passes: [{}] };
    model.subModels = [piece];
    const child = add('attachment', actor);
    child._lpos.x = 1;
    const { state } = history.capture();
    assert.equal(history.capture().state.models, state.models);
    const owner = change === 'rebound' ? add('future-owner', scene) : actor;
    if (change === 'rebound') model.node = owner;
    if (change === 'missing') models.pop();
    if (change === 'replaced submodel') model.subModels[0] = { ...piece };
    if (change === 'replaced mesh') piece.subMesh = {};
    if (change === 'replaced pass') piece.passes[0] = {};
    const current = history.capture().state;
    assert.notEqual(current.models, state.models);
    actor._lpos.x = 4;
    hud._lpos.x = 37;
    window.reviewCocos.pause(true);
    assertPartial(history, state, ['actor'], 'hud');
    assert.ok(history.editableIds().includes('attachment'));
    assert.equal(history.inspect('attachment').worldPosition[0], 1);
    assert.equal(history.edit([{ id: 'hud', position: [7, 0, 0] }]), true);
    assert.equal(history.edit([{ id: 'actor', localVisible: false }]), false);
    assert.equal(hud._lpos.x, 7);
    assert.equal(actor._lpos.x, 0);
    if (change !== 'missing') assert.equal(model.enabled, false);
    assert.equal(history.show(current), true);
    assert.equal(history.partialCount, 0);
    assert.equal(model.enabled, true);
    assert.equal(history.leave(), true);
    assert.equal(actor._lpos.x, 4);
    assert.equal(hud._lpos.x, 37);
    assert.equal(model.node, owner);
    assert.equal(model.enabled, true);
    assert.deepEqual(models, change === 'missing' ? [] : [model]);
  });
}

test('a compatible pooled Cocos model is temporarily attached and editable without waking its node', async (t) => {
  const { history, scene, actor } = await sceneFixture(t);
  const { models } = scene.renderScene;
  const calls = [];
  const model = Object.assign(models[0], {
    scene: scene.renderScene,
    subModels: [{}],
    attachToScene(target) {
      calls.push('attach');
      this.scene = target;
    },
    detachFromScene() {
      calls.push('detach');
      this.scene = null;
    },
  });
  const { state } = history.capture();
  models.pop();
  model.scene = null;
  model.enabled = false;
  actor._active = actor._activeInHierarchy = false;
  actor._lpos.x = 13;
  window.reviewCocos.pause(true);
  assert.equal(history.show(state), true);
  assert.equal(history.partialCount, 0);
  assert.ok(history.editableIds() === undefined || history.editableIds().includes('actor'));
  assert.equal(models[0], model);
  assert.equal(model.enabled, true);
  assert.equal(history.edit([{ id: 'actor', localVisible: false }]), true);
  assert.equal(model.enabled, false);
  assert.equal(history.edit([]), true);
  assert.equal(model.enabled, true);
  assert.equal(history.leave(), true);
  assert.deepEqual(calls, ['attach', 'detach']);
  assert.equal(models.length, 0);
  assert.equal(model.scene, null);
  assert.equal(model.enabled, false);
  assert.equal(actor.active, false);
  assert.equal(actor.activeInHierarchy, false);
  assert.equal(actor._lpos.x, 13);
});

test('a failed pool attachment rolls back its registration without losing other Cocos meshes', async (t) => {
  const { history, scene, actor, extra } = await sceneFixture(t);
  const { models } = scene.renderScene;
  const pooled = {
    node: extra,
    enabled: true,
    scene: scene.renderScene,
    subModels: [{}],
    attachToScene(target) {
      this.scene = target;
      this.enabled = true;
      target.models.push(this);
      throw Error('attachment failed after insertion');
    },
    detachFromScene() {
      this.scene = null;
    },
  };
  const stable = models[0];
  models.push(pooled);
  const { state } = history.capture();
  models.pop();
  pooled.scene = null;
  pooled.enabled = false;
  actor._lpos.x = 71;
  window.reviewCocos.pause(true);
  assertPartial(history, state, ['extra'], 'actor');
  assert.deepEqual(models, [stable]);
  assert.equal(pooled.scene, null);
  assert.equal(pooled.enabled, false);
  assert.equal(history.edit([{ id: 'actor', position: [9, 0, 0] }]), true);
  assert.equal(actor._lpos.x, 9);
  assert.equal(history.leave(), true);
  assert.equal(actor._lpos.x, 71);
  assert.deepEqual(models, [stable]);
  assert.equal(stable.enabled, true);
  assert.equal(pooled.scene, null);
  assert.equal(pooled.enabled, false);
});

test('deleted UI branch reconstructs packed sprites in order without waking scripts or leaving sort jobs', async (t) => {
  const { history, scene, director, add } = await sceneFixture(t);
  const cc = window.cc;
  const parent = add('board', scene);
  const item = add('item', parent);
  const neighbor = add('neighbor', scene);
  const texture = { isValid: true };
  const frame = {
    _original: { _texture: texture, _x: 5, _y: 6 },
    rect: { x: 1024, y: 128, width: 90, height: 93 },
    originalSize: { width: 96, height: 96 },
    offset: { x: 2, y: 3 },
  };
  const queue = new Map([[scene.uuid, scene]]);
  const created = [];
  cc.UITransform = class {
    static priorityChangeNodeMap = queue;
    setContentSize(width, height) {
      this._contentSize = { width, height };
    }
    setAnchorPoint(x, y) {
      this.anchorPoint = { x, y };
    }
  };
  cc.SpriteFrame = class {
    reset(info) {
      Object.assign(this, info);
    }
  };
  cc.Sprite = class {
    _renderFlag = true;
    renderData = { vertDirty: false };
    updateRenderer() {}
  };
  cc.Node = class {
    constructor(name) {
      const node = add('preview-' + name, null);
      node._children = [];
      node._uiProps = {};
      Object.defineProperties(node, {
        parent: {
          get() {
            return this._parent;
          },
        },
        children: {
          get() {
            return this._children;
          },
        },
      });
      node.addComponent = (Type) => {
        if (Type === cc.UITransform) return (node._uiProps._uiTransformComp = new Type());
        if (Type !== cc.Sprite) throw Error('unexpected script');
        return (node._uiProps._uiComp = new Type());
      };
      node._destroyImmediate = this._destroyImmediate;
      created.push(node);
      return node;
    }
    _destroyImmediate() {
      assert.equal(this.parent, null);
      assert.equal(this.children.length, 0);
      this.isValid = false;
    }
  };
  director._nodeActivator = {
    activateNode(node) {
      queue.set(node.parent.uuid, node.parent);
    },
  };
  const sprite = new cc.Sprite();
  sprite._spriteFrame = frame;
  item._uiProps = {
    _uiTransformComp: { _contentSize: { width: 38, height: 39 }, anchorPoint: { x: 0.1, y: 0.8 } },
    _uiComp: sprite,
    localOpacity: 0.72,
  };
  parent._lpos.x = 3;
  item._lpos.x = 8;
  const state = history.capture().state;
  frame.rect.width = 120;
  frame._original = null;
  item.isValid = parent.isValid = false;
  scene.children.splice(scene.children.indexOf(parent), 1);
  const before = (scene._children = scene.children);
  Object.defineProperty(scene, 'children', {
    get() {
      return this._children;
    },
  });
  window.reviewCocos.pause(true);
  assert.ok(history.show(state));
  assert.equal(history.replicaCount, 2);
  assert.equal(history.partialCount, 0);
  const [board, icon] = created;
  assert.deepEqual(scene.children.slice(-2), [board, neighbor]);
  assert.deepEqual(board.children, [icon]);
  assert.equal(history.inspect('item').worldPosition[0], 11);
  const ui = icon._uiProps._uiComp,
    saved = ui._spriteFrame;
  assert.deepEqual(saved.rect, { x: 5, y: 6, width: 90, height: 93 });
  assert.equal(saved.texture, texture);
  assert.equal(saved.packable, false);
  assert.equal(icon._uiProps.localOpacity, 0.72);
  assert.deepEqual(icon._uiProps._uiTransformComp.anchorPoint, { x: 0.1, y: 0.8 });
  assert.ok(history.edit([{ id: 'board', position: [14, 0, 0] }]));
  assert.equal(history.inspect('item').worldPosition[0], 22);
  assert.ok(ui.renderData.vertDirty);
  assert.ok(history.edit([{ id: 'item', localVisible: false }]));
  assert.equal(icon.activeInHierarchy, false);
  assert.ok(history.leave());
  assert.equal(scene.children, before);
  assert.ok(created.every((node) => !node.isValid));
  assert.deepEqual([...queue], [[scene.uuid, scene]]);
});
