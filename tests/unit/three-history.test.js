import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createThreeHistory } from '../../src/runtime/adapters/three-history.js';
import { threeObjects } from '../../src/runtime/adapters/three-objects.js';

// Use the same Three.js math, scene graph and mesh raycasts as the browser
// fixture. Only GPU submission is replaced in this test.
const source = readFileSync(new URL('../../vendor/three/preview-0.171.0.js', import.meta.url), 'utf8');
const T = runInNewContext(source + '\nReviewThree', { console });

function fixture() {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.z = 8;
  const group = new T.Group();
  const geometry = new T.BufferGeometry();
  const positions = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0, 0.5, 0]);
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3));
  const actor = new T.Mesh(geometry, new T.MeshBasicMaterial({ side: T.DoubleSide }));
  actor.rotation.order = 'ZYX';
  group.add(actor);
  scene.add(group);
  const renderer = {
    render(scene, camera) {
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
    },
  };
  const history = createThreeHistory(() => ({ scene, camera, renderer }));
  const canvas = { getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 320, height: 320 }) };
  const objects = threeObjects(canvas, scene, () => camera);
  const id = 'three:' + actor.id;
  const parent = 'three:' + group.id;
  const first = history.capture().state;
  actor.position.x = 1;
  const second = history.capture().state;
  actor.position.x = 3;
  group.position.y = 1;
  return { actor, group, renderer, history, first, second, objects, id, parent };
}

test('Three through picks order distinct meshes by depth, skipping hidden or clipped geometry', () => {
  const { actor, group, objects, id, history, first } = fixture();
  assert.equal(history.show(first), true);
  const back = actor.clone(), front = actor.clone();
  back.position.z = -2;
  front.position.z = 2;
  const hidden = actor.clone(), clipped = actor.clone();
  hidden.visible = false;
  clipped.position.z = -200;
  group.add(back, front, hidden, clipped);
  group.updateMatrixWorld();
  const raycast = front.raycast;
  front.raycast = function (raycaster, hits) {
    raycast.call(this, raycaster, hits);
    if (hits.length) hits.push({ distance: 14 });
  };
  objects.append({ id: 'root', path: 'root', visible: true }, [], 100);
  const expected = ['three:' + front.id, id, 'three:' + back.id];
  assert.equal(objects.pick(160, 160), expected[0]);
  assert.deepEqual(objects.pickAll(160, 160), expected);
  assert.deepEqual(objects.pickAll(10, 10), []);
  const reader = objects.historyReader();
  assert.deepEqual(reader.pickAll(160, 160).map((n) => n.id), expected);
  assert.equal(reader.pick(160, 160).id, expected[0]);
  assert.deepEqual(reader.pickAll(10, 10), []);
  objects.clear();
  assert.deepEqual(objects.pickAll(160, 160), []);
  assert.equal(reader.pickAll(160, 160).at(-1).id, expected[2]);
});

test('Three edits refresh parent and mesh projections and picking without changing the sampled pose', () => {
  const { history, first, second, actor, group, objects, id, parent } = fixture();
  const before = first.values.slice();
  assert.equal(history.edit([]), false);
  assert.equal(history.show(first), true);
  const original = objects.historyReader();
  assert.equal(original.pick(160, 160).id, id);
  assert.equal(
    history.edit([
      { id: parent, position: [1, 0, 0] },
      { id, position: [1, 0, 0], rotation: [0, 0, 45], scale: [1.5, 1, 1] },
    ]),
    true,
  );
  const moved = objects.historyReader();
  const node = moved.inspect(id);
  assert.deepEqual(Array.from(node.worldPosition), [2, 0, 0]);
  assert.equal(node.rotationOrder, 'ZYX');
  assert.equal(node.rotation[2], 45);
  assert.equal(node.scale[0], 1.5);
  assert.ok(node.gizmo.origin[0] > 220);
  assert.ok(node.bounds.x > 200);
  assert.deepEqual(moved.inspect(parent).bounds, node.bounds);
  assert.equal(moved.pick(160, 160), null);
  assert.equal(moved.pick(...node.gizmo.origin).id, id);
  assert.equal(history.edit([{ id: parent, localVisible: false }]), true);
  const hidden = objects.historyReader();
  assert.equal(hidden.inspect(id).visible, false);
  assert.equal(hidden.inspect(id).hiddenByParent, true);
  assert.equal(hidden.inspect(id).localVisible, true);
  assert.equal(hidden.inspect(id).gizmo, undefined);
  assert.equal(hidden.pick(160, 160), null);
  assert.equal(actor.position.x, 0);
  assert.equal(history.edit([{ id: parent, localVisible: true }]), true);
  assert.equal(objects.historyReader().pick(160, 160).id, id);
  assert.equal(history.edit([{ id, position: [6, 0, 0] }]), true);
  assert.equal(history.edit([]), true);
  assert.equal(actor.position.x, 0);
  assert.deepEqual(first.values, before);
  assert.equal(history.edit([{ id: parent, localVisible: false }]), true);
  assert.equal(history.show(second), true);
  assert.equal(actor.position.x, 1);
  assert.equal(group.visible, true);
  assert.equal(history.edit([{ id, localVisible: false, position: [2, 0, 0] }]), true);
  assert.equal(history.leave(), true);
  assert.equal(actor.position.x, 3);
  assert.equal(actor.visible, true);
  assert.equal(group.position.y, 1);
  assert.equal(history.edit([]), false);
});

test('Three rejects unknown or malformed edits and rolls back a failed render', () => {
  const { history, first, actor, renderer, id } = fixture();
  assert.equal(history.show(first), true);
  const position = [2, 0, 0];
  assert.equal(history.edit([{ id, position }]), true);
  position[0] = 12;
  for (const bad of [
    [{ id: 'three:missing', position }],
    [{ id, localVisible: 0 }],
    [{ id, rotation: [0, NaN, 0] }],
    [{ id, scale: [1, 2] }],
    [
      { id, position },
      { id, localVisible: false },
    ],
  ])
    assert.equal(history.edit(bad), false);
  assert.equal(actor.position.x, 2);
  const draw = renderer.render;
  renderer.render = () => {
    renderer.render = draw;
    throw Error('draw failed');
  };
  assert.equal(history.edit([{ id, position: [7, 0, 0] }]), false);
  assert.equal(actor.position.x, 2);
  assert.equal(history.show(first), true);
  assert.equal(actor.position.x, 0);
  assert.equal(history.leave(), true);
  assert.equal(actor.position.x, 3);
});

test('Three restores detached originals and leaves replacement meshes and materials alone', () => {
  const { history, first, group, actor, id } = fixture();
  assert.equal(history.show(first), true);
  assert.equal(history.capture(), null);
  assert.equal(history.edit([{ id, localVisible: false, position: [12, 0, 0] }]), true);
  const replacement = actor.clone();
  replacement.position.x = 42;
  actor.material = new T.MeshBasicMaterial({ opacity: 0.4 });
  group.remove(actor);
  group.add(replacement);
  assert.equal(history.show(first), false);
  assert.equal(actor.position.x, 3);
  assert.equal(actor.visible, true);
  assert.equal(actor.material.opacity, 0.4);
  assert.equal(replacement.position.x, 42);
  assert.equal(replacement.visible, false);
  assert.equal(group.position.y, 1);
  assert.equal(history.leave(), true);
});
