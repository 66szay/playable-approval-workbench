import { clip } from '../full/protocol.js';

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
  function pick(x, y) {
    if (!rows.size) return;
    const raycaster = rayFor(lens(), canvas, x, y);
    const hits = [];
    let nearest = Infinity,
      selected = null;
    for (const [id, { mesh }] of rows) {
      hits.length = 0;
      try {
        mesh.raycast(raycaster, hits);
      } catch {
        continue;
      }
      for (const hit of hits) {
        if (hit.distance < nearest) {
          nearest = hit.distance;
          selected = id;
        }
      }
    }
    return selected;
  }
  return { canvas, append, inspect, pick, clear: () => rows.clear() };
}
