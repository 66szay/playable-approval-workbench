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

test('Cocos rejects changed scenes, geometry, viewports and render errors without keeping a partial pose', (t) => {
  const { history, director, scene, actor, extra, lens } = fixture(t);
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
  extra.isValid = false;
  assert.equal(history.show(state), false);
  extra.isValid = true;
  const model = scene.renderScene.models.pop();
  assert.equal(history.show(state), false);
  assert.equal(actor._lpos.x, 4);
  scene.renderScene.models.push(model);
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

test('Cocos preview edits inherit visibility, refresh the picker and restore both baselines', async (t) => {
  const { history, director, scene, actor, extra, hud, label } = fixture(t);
  // Use the actual Cocos hierarchy reader with a small engine fixture.
  await import('../../src/runtime/adapters/cocos.js');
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
  scene.children.pop();
  actor.children.push(extra);
  extra.parent = actor;
  label.enabledInHierarchy = true;
  const pooled = { node: extra, enabled: true };
  scene.renderScene.models.push(pooled);
  for (const [name, node] of Object.entries({ scene, actor, extra, hud })) {
    node.uuid = node.name = name;
    node.position = node._lpos;
    node.scale = node._lscale;
    node.eulerAngles = node._lrot;
    Object.defineProperty(node, 'worldPosition', {
      get: () => ({ x: (node.parent?.worldPosition.x || 0) + node._lpos.x, y: 0, z: 0 }),
    });
  }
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
