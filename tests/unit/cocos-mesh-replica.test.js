import test from 'node:test';
import assert from 'node:assert/strict';
import { captureMesh, restoreMesh } from '../../src/runtime/adapters/cocos-mesh-replica.js';

function fixture(t) {
  class Asset {
    isValid = true;
    addRef() {
      assert.fail('capture must not change resource ownership');
    }
    decRef() {
      assert.fail('the scene owns the shared source assets');
    }
  }
  class Mesh extends Asset {
    struct = {};
    renderingSubMeshes = [{}, {}];
  }
  class Material extends Asset {
    passes = [{}, {}];
  }
  class MeshRenderer {
    constructor(node) {
      this.node = node;
    }
    get materials() {
      assert.fail('reading .materials instantiates materials');
    }
    get material() {
      assert.fail('reading .material instantiates a material');
    }
    getRenderMaterial(i) {
      return this.instance || this.sharedMaterials[i];
    }
  }
  const cc = {
    js: { getClassByName: (name) => (name === 'cc.MeshRenderer' ? MeshRenderer : undefined) },
    Mesh,
    Material,
    isValid: (value, strict) => !strict || !value.pendingDestroy,
  };
  globalThis.window = { cc };
  t.after(() => delete globalThis.window);
  function createNode() {
    return {
      activeInHierarchy: false,
      components: [],
      getComponent: function (Type) {
        return this.components.find((item) => item instanceof Type);
      },
      addComponent(Type) {
        assert.equal(Type, MeshRenderer);
        const renderer = new Type(this);
        this.components.push(renderer);
        return renderer;
      },
    };
  }
  const node = createNode(),
    mesh = new Mesh(),
    materials = [new Material(), new Material()];
  const model = {
    type: 0,
    node,
    transform: node,
    enabled: true,
    subModels: mesh.renderingSubMeshes.map((subMesh, i) => ({
      subMesh,
      passes: materials[i].passes.slice(),
    })),
  };
  const renderer = Object.assign(node.addComponent(MeshRenderer), {
    mesh,
    model,
    sharedMaterials: materials.slice(),
    visibility: 4,
    priority: 3,
    shadowCastingMode: 1,
    receiveShadow: 0,
    shadowBias: 0.25,
    shadowNormalBias: 0.5,
  });
  node.activeInHierarchy = renderer.enabledInHierarchy = true;
  return { cc, createNode, node, renderer, model, mesh, materials, MeshRenderer };
}

test('a recorded static Cocos mesh survives replacement and reuses only its original source assets', (t) => {
  const { cc, node, mesh, materials, renderer, model, createNode, MeshRenderer } = fixture(t);
  const script = {
    onLoad() {
      assert.fail('game lifecycle');
    },
  };
  node.components.push(script);
  // Creator can register MeshRenderer in cc.js without exporting it on cc.
  assert.equal(cc.MeshRenderer, undefined);
  const sample = captureMesh(model);
  assert.ok(sample?.bytes > 0);
  assert.ok(Object.isFrozen(sample));
  const prohibited = [node, script, renderer, model, ...model.subModels];
  const seen = new Set();
  function check(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    assert.ok(!prohibited.includes(value), 'retained scene or component');
    Object.values(value).forEach(check);
  }
  check(sample);
  assert.ok(seen.has(mesh) && materials.every((m) => seen.has(m)));
  renderer.mesh = new cc.Mesh();
  renderer.sharedMaterials[0] = new cc.Material();
  renderer.priority = 27;
  node.isValid = renderer.isValid = model.isValid = false;
  model.node = null;
  model.subModels.length = 0;
  const target = createNode();
  const replica = restoreMesh(target, sample);
  assert.equal(target.activeInHierarchy, false);
  assert.deepEqual(target.components, [replica]);
  assert.equal(replica.constructor, MeshRenderer);
  assert.equal(replica.mesh, mesh);
  assert.equal(replica.priority, 3);
  assert.equal(replica.visibility, 4);
  assert.equal(replica.shadowCastingMode, 1);
  assert.equal(replica.receiveShadow, 0);
  assert.equal(replica.shadowBias, 0.25);
  assert.equal(replica.shadowNormalBias, 0.5);
  assert.equal(replica.getRenderMaterial(0), materials[0]);
  assert.equal(replica.getRenderMaterial(1), materials[1]);
  replica.sharedMaterials[0] = null;
  assert.equal(restoreMesh(createNode(), sample).getRenderMaterial(0), materials[0]);
});

test('Cocos replicas reject skinned, dynamic, script-owned and mismatched draws', (t) => {
  for (const mutate of [
    ({ model }) => (model.type = 1),
    ({ model }) => (model.transform = {}),
    ({ renderer }) => (renderer.enabledInHierarchy = false),
    ({ renderer }) => (renderer.bakeSettings = { texture: {} }),
    ({ renderer }) => (renderer.isGlobalStandardSkinObject = true),
    ({ renderer, materials }) => (renderer.instance = { owner: renderer, parent: materials[0] }),
    ({ renderer, MeshRenderer }) =>
      Object.setPrototypeOf(renderer, class GameRenderer extends MeshRenderer {}.prototype),
    ({ mesh }) => (mesh.struct.dynamic = {}),
    ({ mesh }) => (mesh.struct.morph = {}),
    ({ mesh, node }) => (mesh._callbackTable = { loaded: { target: node } }),
    ({ materials, node }) => (materials[0]._owner = { node }),
    ({ model }) => (model.subModels[0].subMesh = {}),
    ({ model }) => (model.subModels[1].passes[0] = {}),
    ({ node }) =>
      (node.getComponent = () => {
        throw Error('disposed renderer');
      }),
  ]) {
    const f = fixture(t);
    mutate(f);
    assert.equal(captureMesh(f.model), null, String(mutate));
  }
});

test('Cocos fails closed before creating components on stale resources or an occupied target', (t) => {
  for (const mutate of [
    ({ mesh }) => (mesh.isValid = false),
    ({ mesh }) => (mesh.pendingDestroy = true),
    ({ mesh }) => (mesh.renderingSubMeshes[0] = {}),
    ({ mesh }) => (mesh.renderingSubMeshes[1].isValid = false),
    ({ materials }) => (materials[1].pendingDestroy = true),
    ({ materials }) => (materials[0].passes[1] = {}),
    ({ materials }) => materials[1].passes.pop(),
    ({ materials }) => (materials[1].passes[0].isValid = false),
    ({ target }) => (target.activeInHierarchy = true),
    ({ target }) => target.components.push({}),
  ]) {
    const f = fixture(t);
    f.cc.MeshRenderer = f.MeshRenderer;
    delete f.cc.js;
    const sample = captureMesh(f.model);
    assert.ok(sample);
    const target = f.createNode();
    mutate({ ...f, target });
    const count = target.components.length;
    assert.throws(() => restoreMesh(target, sample));
    assert.equal(target.components.length, count);
  }
});
