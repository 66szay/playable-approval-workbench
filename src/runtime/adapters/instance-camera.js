import { observeInstances } from './instance-capture.js';
import { createInstanceRenderer } from './instance-renderer.js';
import { renderPose, renderDetails } from './render-transform.js';
import { historyDetails, limitHits } from '../full/history-query.js';

// The editor layer is a sibling of the game's body. The original composite and
// its UI stay in place underneath it. Returning to the game needs no game tick.
function createSurface(internal, offscreen = false) {
  const canvas = offscreen ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
  internal.add(canvas);
  const style = {
    position: 'fixed',
    left: '0px',
    top: '0px',
    width: '100vw',
    height: '100vh',
    margin: '0',
    padding: '0',
    border: '0',
    transform: 'none',
    display: 'block',
    pointerEvents: 'none',
    zIndex: '2147483647',
  };
  if (!offscreen)
    for (const [key, value] of Object.entries(style))
      canvas.style.setProperty(
        key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()),
        value,
        'important',
      );
  canvas.setAttribute?.('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: true, alpha: false });
  if (!gl) throw Error('独立视图需要 WebGL 2');
  const handles = [];
  function allocate(type) {
    const value = gl['create' + type]();
    if (!value) throw Error('编辑器绘图资源不足');
    handles.push([type, value]);
    return value;
  }
  function clear(keepPrograms = false) {
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(null);
    let keep = 0;
    for (const handle of handles) {
      const [type, value] = handle;
      if (keepPrograms && type === 'Program') handles[keep++] = handle;
      else gl['delete' + type](value);
    }
    handles.length = keep;
    if (!keepPrograms) {
      canvas.remove?.();
      canvas.width = canvas.height = 1;
    }
  }
  return { canvas, gl, allocate, clear };
}

function createDriver(source, surface, historical = false) {
  const { canvas } = source;
  let frame, renderer, view, error, ids, layer, previous, sample;
  let changes = new Map();
  const programs = historical ? new Map() : undefined;
  const rows = new Map();
  function prepare(state, size) {
    if (error) throw error;
    if (renderer) return renderer;
    try {
      if (historical && !state) throw Error('未显示历史模型');
      const data = historical ? new Map() : null;
      frame = source.snapshot(state, previous, data);
      previous = data;
      if (!frame) throw Error('当前画面没有三维实例');
      layer = surface();
      renderer = createInstanceRenderer(layer.gl, canvas, frame, layer.allocate, programs, size);
      return renderer;
    } catch (e) {
      layer?.clear();
      error = e;
      throw e;
    }
  }
  function draw(next) {
    ids = sample = null;
    view = next;
    if (!view) return layer?.canvas.remove();
    prepare().render(view);
    if (!layer.canvas.isConnected) document.documentElement.append(layer.canvas);
  }
  function clear(reuse = false) {
    const retain = reuse && programs && programs.size <= 16 && !layer?.gl.isContextLost();
    layer?.clear(!!retain);
    if (!retain) {
      programs?.clear();
      previous = null;
    }
    rows.clear();
    changes = new Map();
    error = ids = sample = view = renderer = frame = null;
  }

  function edit(edits) {
    if (!historical || !view || !renderer || !Array.isArray(edits)) return false;
    const next = new Map();
    try {
      for (const patch of edits) {
        if (typeof patch?.id !== 'string' || !/^instance:[1-9]\d*$/.test(patch.id)) return false;
        const key = Number(patch.id.slice(9));
        if (key > renderer.count || next.has(key)) return false;
        const transform = ['position', 'rotation', 'scale'].some((k) => patch[k] !== undefined);
        const model = transform && renderer.model(key);
        if (transform && !model) return false;
        const pose = renderPose(model ? model.center : [0, 0, 0], patch);
        next.set(key, {
          localVisible: pose.localVisible,
          pose: model ? pose : undefined,
          matrix: model ? model.matrix(model.center, pose) : undefined,
        });
      }
    } catch {
      return false;
    }
    try {
      renderer.edit(next);
      draw(view);
      if (layer.gl.isContextLost() || layer.gl.getError() !== layer.gl.NO_ERROR) throw Error('重绘失败');
      changes = next;
      return true;
    } catch {
      try {
        renderer.edit(changes);
        draw(view);
      } catch {
        clear();
      }
      return false;
    }
  }

  // A depth-tested ID pass uses the same vertex shader and camera as the colour
  // pass. Cache it for all picks, peer bounds and inspections in this view.
  function index() {
    if (ids) return;
    const { width, height } = renderer;
    ids = renderer.render(view, true);
    for (const row of rows.values()) row.box = null;
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0; x < width; x++, i += 4) {
        const key = ids[i] + ids[i + 1] * 256;
        if (!key) continue;
        const row = rows.get(key);
        if (!row) continue;
        const box = (row.box ||= [x, y, x, y]);
        if (x < box[0]) box[0] = x;
        if (x > box[2]) box[2] = x;
        box[3] = y;
      }
  }
  function pick(x, y) {
    if (!renderer || !rows.size || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return null;
    index();
    const { width, height } = renderer;
    const i =
      4 *
      ((height - 1 - Math.floor((y * height) / innerHeight)) * width + Math.floor((x * width) / innerWidth));
    return rows.get(ids[i] + ids[i + 1] * 256)?.node.id || null;
  }
  function pickAll(x, y) {
    const front = pick(x, y);
    if (!front) return [];
    const px = Math.floor((x * renderer.width) / innerWidth),
      py = renderer.height - 1 - Math.floor((y * renderer.height) / innerHeight);
    if (sample?.x !== px || sample.y !== py) {
      // Reuse a hover sample on click. Keep the ordinary ID buffer and the
      // visible boxes unchanged, including the renderer's tie-breaking rule.
      const hits = [front];
      const keys = renderer.render(view, true, { x: px, y: py });
      for (const key of keys) {
        const node = rows.get(key)?.node;
        if (node?.visible && node.id !== front) hits.push(node.id);
      }
      sample = { x: px, y: py, hits };
    }
    return sample.hits;
  }
  function lookup(id) {
    if (typeof id === 'string' && id.startsWith('instance:')) return rows.get(Number(id.slice(9)));
  }
  const objects = {
    canvas,
    clear,
    pick,
    pickAll,
    append(parent, nodes, limit) {
      try {
        prepare();
      } catch {
        return;
      }
      rows.clear();
      ids = sample = null;
      let key = 0;
      for (const [j, b] of frame.batches.entries()) {
        for (let n = 0; n < b.instances && nodes.length < limit; n++) {
          const name = '3D 实例 ' + (j + 1) + '.' + (n + 1);
          const localVisible = changes.get(++key)?.localVisible !== false;
          const node = {
            id: 'instance:' + key,
            name,
            path: parent.path + '/' + name,
            parentId: parent.id,
            kind: 'webgl-draw',
            components: ['WebGL 2', b.indices ? 'drawElementsInstanced' : 'drawArraysInstanced'],
            visible: parent.visible && localVisible,
            localVisible,
            hiddenByParent: !parent.visible,
          };
          nodes.push(node);
          rows.set(key, {
            node,
            ...renderer.models[key - 1],
            instance: { batch: j + 1, index: n + 1, total: b.instances },
          });
        }
      }
    },
    inspect(id) {
      const row = lookup(id);
      if (!row) return;
      index();
      let bounds;
      if (row.box) {
        const [l, b, r, t] = row.box;
        const sx = innerWidth / renderer.width,
          sy = innerHeight / renderer.height;
        bounds = { x: l * sx, y: (renderer.height - 1 - t) * sy, w: (r - l + 1) * sx, h: (t - b + 1) * sy };
      }
      const result = { ...row.node, bounds, instance: row.instance };
      if (historical) {
        const key = Number(id.slice(9));
        const model = renderer.model(key);
        if (model) {
          const pose = changes.get(key)?.pose || renderPose(model.center, row.node);
          const rect = { left: 0, top: 0, width: innerWidth, height: innerHeight };
          Object.assign(result, renderDetails(pose, model.projection, rect));
          result.components = [...result.components, '渲染空间相对变换'];
        }
      }
      return result;
    },
    historyReader() {
      const root = { id: 'instance:root', name: '3D 实例', kind: 'scene', path: '3D 实例', visible: true };
      let version, nodes, details;
      function refresh() {
        if (changes === version) return;
        version = changes;
        nodes = [root];
        objects.append(root, nodes, 10001);
        Object.freeze(nodes);
        details = historyDetails((id) => (id === root.id ? root : objects.inspect(id)), pick);
      }
      return {
        nodes() {
          refresh();
          return nodes;
        },
        inspect(id) {
          refresh();
          return details.inspect(id);
        },
        pick(x, y) {
          refresh();
          return details.pick(x, y);
        },
        pickAll(x, y) {
          refresh();
          return limitHits(pickAll(x, y)).map(details.inspect);
        },
      };
    },
  };
  return {
    objects,
    draw,
    pick,
    pickAll,
    edit,
    editableIds: () =>
      historical && view && renderer
        ? Array.from({ length: renderer.count }, (_, i) => 'instance:' + (i + 1))
        : [],
    preview(state, width, height, paused) {
      if (
        !historical ||
        !paused ||
        !state?.layout ||
        typeof OffscreenCanvas !== 'function' ||
        ![width, height].every((v) => Number.isSafeInteger(v) && v > 0 && v <= 640)
      )
        return null;
      clear(true);
      try {
        prepare(state, { width, height }).render();
        if (layer.gl.getError() !== layer.gl.NO_ERROR) throw Error('缩略图无法重绘');
        return layer.canvas.transferToImageBitmap();
      } catch {
        clear();
        return null;
      }
    },
    show(state) {
      if (!historical || !state?.layout || !canvas.isConnected) return false;
      clear(true);
      try {
        prepare(state);
        // The historical clip transform is already part of the renderer.
        // Keep this opaque model layer separate from the original composite.
        draw({});
        if (layer.gl.getError() !== layer.gl.NO_ERROR) throw Error('历史实例无法重绘');
        return true;
      } catch {
        clear();
        return false;
      }
    },
    get active() {
      return !!view;
    },
    focusKind: 'webgl-draw',
    get inspectOnRestore() {
      return !!renderer && rows.size > 0;
    },
    get canvas() {
      return view ? layer.canvas : canvas;
    },
    read: () => prepare().initial,
    focus: (id) => lookup(id)?.center,
    focusRadius: (id) => lookup(id)?.radius,
  };
}

export function observeInstanceCamera(three, internal) {
  const skip = (canvas) =>
    internal.has(canvas) ||
    three.has(canvas) ||
    !!(window.cc?.director || window.playableReviewCamera || window.rv?.flow);
  const find = observeInstances(skip);
  let surface, historySurface, previewSurface, driver;
  function editor() {
    if (!surface || surface.gl.isContextLost()) surface = createSurface(internal);
    return surface;
  }
  function preview() {
    if (!historySurface || historySurface.gl.isContextLost()) historySurface = createSurface(internal);
    return historySurface;
  }
  function thumbnail() {
    if (!previewSurface || previewSurface.gl.isContextLost()) previewSurface = createSurface(internal, true);
    return previewSurface;
  }
  return () => {
    const source = find();
    if (!source) return;
    if (driver?.objects.canvas !== source.canvas) {
      driver?.history.leave();
      driver?.objects.clear();
      driver = createDriver(source, editor);
      const recorded = createDriver(source, preview, true);
      const small = createDriver(source, thumbnail, true);
      const current = driver.objects.historyReader;
      driver.history = {
        capture: source.capture,
        show: recorded.show,
        preview: small.preview,
        edit: recorded.edit,
        editableIds: recorded.editableIds,
        leave() {
          recorded.objects.clear();
          small.objects.clear();
        },
      };
      driver.objects.historyReader = () => (recorded.active ? recorded.objects.historyReader() : current());
    }
    return driver;
  };
}
