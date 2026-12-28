import { clip } from '../full/protocol.js';
import { historyDetails, limitHits } from '../full/history-query.js';

// Three's development hook is emitted even by bundled modules and IIFEs.
// Observe the renderer's real onscreen pass without rewriting game source or
// depending on global variable names. Keep offscreen passes out of discovery.
export function observeThree() {
  let latest;
  const observed = new WeakSet();
  const canvases = new WeakSet();
  try {
    if (!('__THREE_DEVTOOLS__' in window)) {
      Object.defineProperty(window, '__THREE_DEVTOOLS__', {
        value: new EventTarget(),
        writable: true,
        configurable: true,
      });
    }
    window.__THREE_DEVTOOLS__?.addEventListener?.('observe', ({ detail: renderer }) => {
      if (
        !renderer?.isWebGLRenderer ||
        observed.has(renderer) ||
        !(renderer.domElement instanceof HTMLCanvasElement)
      )
        return;
      const render = renderer.render;
      if (typeof render !== 'function') return;
      observed.add(renderer);
      canvases.add(renderer.domElement);
      try {
        renderer.render = function (scene, camera) {
          const result = Reflect.apply(render, this, arguments);
          if (
            scene?.isScene &&
            (camera?.isPerspectiveCamera || camera?.isOrthographicCamera) &&
            !renderer.getRenderTarget?.() &&
            (latest?.renderer !== renderer || latest.scene !== scene || latest.camera !== camera)
          ) {
            latest = { renderer, scene, camera, reviewRender: render.bind(renderer) };
          }
          return result;
        };
      } catch {
        /* Frozen renderers can still expose a public bridge. */
      }
    });
  } catch {
    /* A page can own its own development hook. */
  }
  return {
    has: (canvas) => canvases.has(canvas),
    current: () => (latest?.renderer.domElement.isConnected ? latest : null),
  };
}

// Mesh.raycast copies the origin and direction into Three's private Ray. This
// also works with tree-shaken players that don't ship the Raycaster class.
function rayFor(camera, canvas, x, y) {
  const rect = canvas.getBoundingClientRect();
  const nx = (2 * (x - rect.left)) / rect.width - 1;
  const ny = 1 - (2 * (y - rect.top)) / rect.height;
  const near = camera.position.clone().set(nx, ny, -1).unproject(camera);
  const far = camera.position.clone().set(nx, ny, 0.5).unproject(camera);
  const direction = far.sub(near).normalize();
  const origin = camera.isPerspectiveCamera ? camera.getWorldPosition(camera.position.clone()) : near;
  const ray = {
    origin,
    direction,
    intersectsSphere(sphere) {
      const c = sphere.center.clone().sub(origin);
      const t = Math.max(0, c.dot(direction));
      return c.lengthSq() - t * t <= sphere.radius ** 2;
    },
  };
  return { ray, camera, near: camera.isPerspectiveCamera ? camera.near : 0, far: camera.far };
}

function bounds(mesh, camera, canvas) {
  const target = mesh.isInstancedMesh ? mesh : mesh.geometry;
  if (!target.boundingBox) target.computeBoundingBox?.();
  const box = target.boundingBox;
  if (!box || box.isEmpty()) return;
  const rect = canvas.getBoundingClientRect(),
    p = camera.position.clone();
  let x = 1,
    y = 1,
    r = -1,
    b = -1;
  for (let i = 0; i < 8; ++i) {
    p.set((i & 1 ? box.max : box.min).x, (i & 2 ? box.max : box.min).y, (i & 4 ? box.max : box.min).z);
    p.applyMatrix4(mesh.matrixWorld).project(camera);
    if (p.z < -1 || p.z > 1) continue;
    x = Math.min(x, p.x);
    y = Math.min(y, -p.y);
    r = Math.max(r, p.x);
    b = Math.max(b, -p.y);
  }
  if (r <= x || b <= y) return;
  return {
    x: rect.x + ((Math.max(x, -1) + 1) * rect.width) / 2,
    y: rect.y + ((Math.max(y, -1) + 1) * rect.height) / 2,
    w: ((Math.min(r, 1) - Math.max(x, -1)) * rect.width) / 2,
    h: ((Math.min(b, 1) - Math.max(y, -1)) * rect.height) / 2,
  };
}

// Project local-space annotation axes into iframe CSS pixels. The derivatives
// include any rotation and non-uniform scaling inherited from the parent.
function projection(mesh, camera, canvas) {
  const rect = canvas.getBoundingClientRect();
  const vector = (x, y, z) => mesh.position.clone().set(x, y, z);
  const pivot = vector(0, 0, 0).setFromMatrixPosition(mesh.matrixWorld);
  const screen = (p) => {
    p.project(camera);
    return p.z >= -1 && p.z <= 1
      ? [rect.left + ((1 + p.x) * rect.width) / 2, rect.top + ((1 - p.y) * rect.height) / 2]
      : null;
  };
  const origin = screen(pivot.clone());
  if (!origin) return;
  const parent = mesh.parent?.matrixWorld;
  const base = parent && vector(0, 0, 0).applyMatrix4(parent);
  function direction(v) {
    const delta = parent ? v.clone().applyMatrix4(parent).sub(base) : v;
    const step = Math.min(1, 0.0125 / (delta.length() || 1));
    const end = screen(pivot.clone().addScaledVector(delta, step));
    return end ? [(end[0] - origin[0]) / step, (end[1] - origin[1]) / step] : [0, 0];
  }
  const axes = [vector(1, 0, 0), vector(0, 1, 0), vector(0, 0, 1)];
  const inverse = mesh.quaternion.clone().invert();
  const rotationRings = ['x', 'y', 'z'].map((key) => {
    const next = mesh.rotation.clone();
    next[key] += 0.001;
    const q = inverse.clone().setFromEuler(next).multiply(inverse);
    const normal = vector(q.x, q.y, q.z).normalize();
    const a = normal
      .clone()
      .cross(Math.abs(normal.y) < 0.85 ? axes[1] : axes[0])
      .normalize();
    return [direction(a), direction(normal.cross(a))];
  });
  return {
    origin,
    moveAxes: axes.map(direction),
    scaleAxes: axes.map((v) => direction(v.clone().applyQuaternion(mesh.quaternion))),
    rotationRings,
  };
}

export function threeObjects(canvas, scene, lens) {
  const rows = new Map();
  function append(parent, nodes, limit) {
    rows.clear();
    scene.traverseVisible((mesh) => {
      if (
        !mesh.isMesh ||
        !mesh.geometry ||
        !mesh.material ||
        mesh.material.visible === false ||
        !mesh.layers.test(lens().layers) ||
        nodes.length >= limit
      )
        return;
      const id = 'three:' + mesh.id;
      const name = clip(mesh.name || mesh.type + ' ' + mesh.id);
      const parents = [];
      for (let n = mesh.parent; n && n !== scene; n = n.parent) if (n.name) parents.unshift(clip(n.name));
      const node = {
        id,
        name,
        parentId: parent.id,
        kind: 'webgl-draw',
        path: clip([parent.path, ...parents, name].join('/'), 1024),
        components: ['Three.js', mesh.type, mesh.geometry.type],
        visible: parent.visible,
        localVisible: true,
        hiddenByParent: !parent.visible,
      };
      rows.set(id, { node, mesh });
      nodes.push(node);
    });
  }
  function inspect(id) {
    const row = rows.get(id);
    if (!row) return null;
    return { ...row.node, bounds: bounds(row.mesh, lens(), canvas) };
  }
  function inspectHistory(id, index = rows) {
    const row = index.get(id);
    if (!row) return null;
    const { mesh, node } = row;
    // Read the rendered matrix as-is. Do not update a paused scene's transforms
    // or expose editable local vectors on the live inspector's draw items.
    const rotation = mesh.rotation;
    let box;
    if (node.visible && mesh.isMesh && mesh.geometry) box = bounds(mesh, lens(), canvas);
    else if (node.visible && mesh.isGroup) {
      // A transformed group has no geometry of its own. Use its visible
      // descendants in the same presentation to size the selection outline.
      mesh.traverseVisible((child) => {
        if (!child.isMesh || !child.geometry || !index.get('three:' + child.id)?.node.visible) return;
        const b = bounds(child, lens(), canvas);
        if (!b) return;
        if (!box) box = b;
        else {
          const x = Math.min(box.x, b.x),
            y = Math.min(box.y, b.y);
          box.w = Math.max(box.x + box.w, b.x + b.w) - x;
          box.h = Math.max(box.y + box.h, b.y + b.h) - y;
          box.x = x;
          box.y = y;
        }
      });
    }
    return {
      ...node,
      bounds: box,
      position: mesh.position.toArray(),
      rotation: [rotation.x, rotation.y, rotation.z].map((angle) => (angle * 180) / Math.PI),
      rotationOrder: rotation.order,
      scale: mesh.scale.toArray(),
      worldPosition: mesh.position.clone().setFromMatrixPosition(mesh.matrixWorld).toArray(),
      gizmo: node.visible ? projection(mesh, lens(), canvas) : undefined,
    };
  }
  function pick(x, y, index = rows, layers) {
    if (!index.size) return;
    const raycaster = rayFor(lens(), canvas, x, y);
    const hits = [];
    let nearest = Infinity,
      selected = null;
    for (const [id, { mesh, node }] of index) {
      if (!mesh.isMesh || !node.visible || !mesh.geometry || !mesh.material) continue;
      hits.length = 0;
      try {
        mesh.raycast(raycaster, hits);
      } catch {
        continue;
      }
      // A single mesh can intersect the ray many times. Its nearest face
      // determines its one position in the selection order.
      let depth = Infinity;
      for (const hit of hits) if (hit.distance < depth) depth = hit.distance;
      if (depth < nearest) {
        nearest = depth;
        selected = id;
      }
      if (layers && depth < Infinity) layers.push({ id, depth });
    }
    return selected;
  }
  function pickAll(x, y, index = rows) {
    const layers = [];
    pick(x, y, index, layers);
    return layers.sort((a, b) => a.depth - b.depth).map((hit) => hit.id);
  }
  function historyReader() {
    const index = new Map(),
      camera = lens();
    function visit(mesh) {
      if (index.size >= 10000) return;
      const id = 'three:' + mesh.id;
      const parent = index.get('three:' + mesh.parent?.id)?.node;
      const name = clip(mesh.name || mesh.type + ' ' + mesh.id);
      // Mesh materials and layer masks affect only the mesh's own geometry.
      const hiddenByParent = !!parent && (parent.hiddenByParent || !parent.localVisible);
      const localVisible = mesh.visible !== false;
      const node = {
        id,
        name,
        parentId: parent?.id,
        path: clip(parent ? parent.path + '/' + name : name, 1024),
        kind: mesh.isScene ? 'scene' : mesh.isCamera ? 'camera' : mesh.isMesh ? 'webgl-draw' : 'node',
        components: ['Three.js', mesh.type, mesh.geometry?.type].filter(Boolean),
        visible:
          localVisible &&
          !hiddenByParent &&
          (!mesh.isMesh || (mesh.layers.test(camera.layers) && mesh.material?.visible !== false)),
        localVisible,
        hiddenByParent,
      };
      index.set(id, { node, mesh });
    }
    scene.traverse(visit);
    if (!index.has('three:' + camera.id)) visit(camera);
    const nodes = Object.freeze(Array.from(index.values(), (row) => row.node));
    const details = historyDetails(
      (id) => inspectHistory(id, index),
      (x, y) => pick(x, y, index),
    );
    return {
      nodes: () => nodes,
      ...details,
      pickAll: (x, y) => limitHits(pickAll(x, y, index)).map(details.inspect),
    };
  }
  return { canvas, append, inspect, inspectHistory, historyReader, pick, pickAll, clear: () => rows.clear() };
}
