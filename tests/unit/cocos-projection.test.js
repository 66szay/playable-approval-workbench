import test from 'node:test';
import assert from 'node:assert/strict';
import { recordedCocosObjects } from '../../src/runtime/adapters/cocos-history.js';
import { captureRays, meshPose, projectedHits } from '../../src/runtime/adapters/cocos-projection.js';

const bounds = { x: 20, y: 30, w: 64, h: 64 };
test('recorded hierarchy, transform and alpha hits survive node destruction and a transparent guide', () => {
  const rows = ['group', 'icon', 'guide'].map((id, i) => ({
    node: {
      deref() {
        throw Error('must not touch the game');
      },
    },
    label: { data: { id, name: id, parentId: i ? 'group' : null, path: i ? 'group/' + id : id } },
    world: [10, 20, i],
    position: [0, 0, i],
    angles: [0, 0, 0],
    scale: [1, 1, 1],
  }));
  const mask = new Uint16Array(16);
  mask[0] = 0xffff;
  const hits = [
    { i: 1, layer: 0, ui: true, bounds },
    { i: 2, layer: 0, ui: true, mask, bounds },
  ];
  const scene = recordedCocosObjects({ rows, hits });
  assert.deepEqual(
    scene.nodes().map((n) => n.id),
    ['group', 'icon', 'guide'],
  );
  assert.deepEqual(scene.inspect('group').bounds, bounds);
  assert.deepEqual(scene.inspect('icon').worldPosition, [10, 20, 1]);
  assert.deepEqual(
    scene.pickAll(52, 62).map((n) => n.id),
    ['icon'],
  );
  assert.deepEqual(
    scene.pickAll(52, 31).map((n) => n.id),
    ['guide', 'icon'],
  );
  assert.deepEqual(scene.pickAll(0, 0), []);
});

test('a deep projected stack retains the bottom object within the history response limit', () => {
  const rows = Array.from({ length: 40 }, (_, id) => ({ label: { data: { id } } }));
  const hits = rows.map((_, i) => ({ i, layer: 0, ui: true, bounds }));
  const stack = recordedCocosObjects({ rows, hits }).pickAll(52, 62);
  assert.equal(stack.length, 32);
  assert.equal(stack[0].id, 39);
  assert.equal(stack.at(-1).id, 0);
});

test('historical ray tests use sampled camera and transforms over coincident bounds', (t) => {
  class Vec3 {
    constructor(x, y, z) {
      Object.assign(this, { x, y, z });
    }
  }
  const checked = [];
  globalThis.innerWidth = 160;
  globalThis.innerHeight = 320;
  globalThis.window = {
    cc: {
      Vec3,
      Mat4: { clone: (m) => ({ ...m }), copy: Object.assign },
      geometry: {
        Ray: { create: () => ({}), fromPoints: (ray, a, b) => ({ a, b }) },
        intersect: {
          rayModel(ray, model) {
            checked.push(ray);
            return model.node.getWorldMatrix({}).depth;
          },
        },
      },
    },
  };
  t.after(() => {
    delete globalThis.innerWidth;
    delete globalThis.innerHeight;
    delete globalThis.window;
  });
  const camera = {
    camera: { width: 320, height: 640 },
    screenPointToRay: (x, y) => ({ o: new Vec3(x, y, 0) }),
    screenToWorld: (p) => p,
  };
  const rays = captureRays(camera, { rect: { left: 0, top: 0, width: 160, height: 320 } });
  camera.screenToWorld = () => {
    throw Error('must not use the live camera');
  };
  const subMesh = { geometricInfo: { indices: [0, 1, 2] } };
  const hits = [70, 0, 3].map((depth, i) => {
    const node = { worldMatrix: { depth } };
    const model = { type: 0, subModels: [{ subMesh }] };
    const pose = meshPose(node, model, (mesh) => new WeakRef(mesh));
    node.worldMatrix.depth = 123;
    return { layer: 1, bounds, i, pose, rays };
  });
  assert.deepEqual(
    projectedHits(hits, 52, 60).map((h) => h.i),
    [2, 0],
  );
  assert.equal(checked.length, 3);
  assert.deepEqual(checked[0], { a: new Vec3(104, 520, 0), b: new Vec3(104, 520, 1) });
  hits[0].pose.parts[0] = { deref: () => undefined };
  assert.deepEqual(
    projectedHits(hits, 52, 60).map((h) => h.i),
    [2, 0],
  );
});
