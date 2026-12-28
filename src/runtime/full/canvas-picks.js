import { clip } from './protocol.js';
import { lastDraw } from './state-2d-ids.js';

// A plain 2D canvas has no retained scene tree. Keep a bounded list of recent
// draw bounds for the pause inspector. Never retain image sources, change the
// draw calls, redraw game logic or export synthetic nodes as layout edits.
export function createCanvasPicks(domVisibility) {
  const proto = window.CanvasRenderingContext2D?.prototype;
  const states = new WeakMap(),
    paints = new WeakMap(),
    index = new Map();
  const limit = 256;
  let paused = false,
    serial = 0,
    paintSerial = 0,
    changed;

  function observe(method, record) {
    const native = proto?.[method];
    if (typeof native !== 'function') return;
    try {
      proto[method] = function (...args) {
        const result = Reflect.apply(native, this, args);
        try {
          lastDraw.delete(this);
          const el = this.canvas;
          if (
            el.isConnected &&
            !window.reviewSandLayers &&
            !window.playableReviewScene &&
            (!el.getRootNode || el.getRootNode() === document)
          ) {
            let state = states.get(el);
            if (!state || state.width !== el.width || state.height !== el.height) {
              state = { width: el.width, height: el.height, items: [] };
              states.set(el, state);
            }
            record(this, state, args);
          }
        } catch {
          // Inspection must never turn a successful game draw into an error.
        }
        return result;
      };
    } catch {
      /* Some runtimes lock the context prototype. */
    }
  }

  function region(ctx, x, y, w, h) {
    const { a, b, c, d, e, f } = ctx.getTransform();
    const cx = a * (x + w / 2) + c * (y + h / 2) + e;
    const cy = b * (x + w / 2) + d * (y + h / 2) + f;
    const dx = (Math.abs(a * w) + Math.abs(c * h)) / 2;
    const dy = (Math.abs(b * w) + Math.abs(d * h)) / 2;
    const left = Math.max(0, cx - dx),
      right = Math.min(ctx.canvas.width, cx + dx);
    const top = Math.max(0, cy - dy),
      bottom = Math.min(ctx.canvas.height, cy + dy);
    if (right > left && bottom > top) return { left, top, right, bottom };
  }

  // Equal bounds can be a repaint or distinct objects occupying the same
  // pixels. Retain only primitive paint keys, never the image or gradient.
  function paintKey(paint) {
    if (!paint || typeof paint !== 'object') return paint;
    let key = paints.get(paint);
    if (!key) paints.set(paint, (key = ++paintSerial));
    return key;
  }
  function add(ctx, state, bounds, name, method, imageArgs) {
    if (!bounds || !ctx.globalAlpha) return;
    const { left, top, right, bottom } = bounds;
    // A full-board fill usually starts a frame. Keep the canvas itself as its
    // hit target instead of creating a second indistinguishable selection.
    if (!left && !top && right === state.width && bottom === state.height) {
      if (method === 'fillRect' && ctx.globalAlpha === 1 && /^#[\da-f]{6}$/i.test(ctx.fillStyle))
        state.items.length = 0;
    } else {
      if (state.items.length === limit) state.items.shift();
      const paint = imageArgs ? imageArgs[0] : method.startsWith('stroke') ? ctx.strokeStyle : ctx.fillStyle;
      const item = { id: 'draw:' + ++serial, name, method, paint: paintKey(paint), ...bounds };
      if (imageArgs?.length === 9) {
        // Different sprites can also share a single source atlas.
        const [, x, y, w, h] = imageArgs;
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
          item.sx = x;
          item.sy = y;
          item.sw = w;
          item.sh = h;
        }
      }
      state.items.push(item);
      lastDraw.set(ctx, item);
    }
    if (paused) changed?.();
  }
  observe('reset', (_, state) => {
    state.items.length = 0;
    state.path = null;
    if (paused) changed?.();
  });
  observe('clearRect', (ctx, state, args) => {
    const b = region(ctx, ...args);
    if (!b) return;
    if (!b.left && !b.top && b.right === state.width && b.bottom === state.height) state.items.length = 0;
    else
      state.items = state.items.filter(
        (s) => s.left < b.left || s.top < b.top || s.right > b.right || s.bottom > b.bottom,
      );
    if (paused) changed?.();
  });
  for (const method of ['fillRect', 'strokeRect'])
    observe(method, (ctx, state, args) => add(ctx, state, region(ctx, ...args), '矩形', method));
  observe('drawImage', (ctx, state, args) => {
    const image = args[0];
    const [x, y, w, h] = args.slice(args.length === 9 ? 5 : 1);
    const b = region(
      ctx,
      x,
      y,
      w ?? (image.naturalWidth || image.videoWidth || image.width),
      h ?? (image.naturalHeight || image.videoHeight || image.height),
    );
    add(ctx, state, b, clip(image.alt || image.id || '图像', 40), 'drawImage', args);
  });
  for (const method of ['fillText', 'strokeText'])
    observe(method, (ctx, state, [text, x, y, maxWidth]) => {
      if (typeof text === 'number') text = String(text);
      if (typeof text !== 'string' || !text.trim()) return;
      const m = ctx.measureText(text);
      const scale = Math.min(1, (maxWidth ?? m.width) / m.width);
      const b = region(
        ctx,
        x - m.actualBoundingBoxLeft * scale,
        y - m.actualBoundingBoxAscent,
        (m.actualBoundingBoxLeft + m.actualBoundingBoxRight) * scale,
        m.actualBoundingBoxAscent + m.actualBoundingBoxDescent,
      );
      add(ctx, state, b, '文字 · ' + clip(text.trim(), 40), method);
    });

  // Basic path primitives have reliable bounds at construction time. Complex
  // paths, arbitrary Path2D objects and pixel buffers fall back to the canvas.
  observe('beginPath', (_, state) => (state.path = null));
  for (const shape of ['arc', 'ellipse', 'rect', 'roundRect'])
    observe(shape, (ctx, state, [x, y, w, h]) => {
      const round = shape === 'arc' || shape === 'ellipse';
      if (shape === 'arc') h = w;
      const b = round ? region(ctx, x - w, y - h, 2 * w, 2 * h) : region(ctx, x, y, w, h);
      state.path = { b, name: round ? '圆形' : '矩形' };
    });
  for (const method of ['fill', 'stroke'])
    observe(method, (ctx, state, [path]) => {
      if (!state.path || typeof path === 'object') return;
      add(ctx, state, state.path.b, state.path.name, method);
    });

  function recent(el) {
    const state = states.get(el);
    if (!state || window.reviewSandLayers || state.width !== el.width || state.height !== el.height)
      return [];
    // Coalesce repeated repaints at inspection/sample time, retaining the
    // latest paint order without changing the live hit index.
    const unique = new Map();
    for (const item of state.items) {
      const parts = [item.left, item.top, item.right, item.bottom, item.method, item.paint, item.name];
      if (item.sx != null) parts.push(item.sx, item.sy, item.sw, item.sh);
      const key = parts.join(',');
      unique.delete(key);
      unique.set(key, item);
    }
    return [...unique.values()];
  }

  function describe(parent, item, order) {
    const name = item.name + ' · ' + order;
    return {
      id: item.id,
      parentId: parent.id,
      kind: 'canvas-draw',
      name,
      path: clip(parent.path + '/' + name, 1024),
      components: ['Canvas 2D', item.method],
      visible: parent.visible,
      localVisible: true,
      hiddenByParent: !parent.visible,
    };
  }

  function bounds(el, rect, item) {
    const sx = rect.width / el.width,
      sy = rect.height / el.height;
    return {
      x: rect.x + item.left * sx,
      y: rect.y + item.top * sy,
      w: (item.right - item.left) * sx,
      h: (item.bottom - item.top) * sy,
    };
  }

  function frameNodes(el, parent, rect, visit) {
    const items = recent(el);
    for (let i = items.length - 1; i >= 0; --i) {
      const node = describe(parent, items[i], i + 1);
      // Local edit offsets are expressed in canvas CSS pixels. A paint has no
      // retained transform of its own. Keep live canvas inspection read-only.
      node.position = [0, 0, 0];
      node.rotation = [0, 0, 0];
      node.scale = [1, 1, 1];
      node.treeOrder = i;
      node.bounds = bounds(el, rect, items[i]);
      if (!visit(node)) return true;
    }
    return false;
  }

  function append(el, parent, nodes, maxNodes) {
    if (!paused) return;
    let order = 0;
    for (const item of recent(el)) {
      if (nodes.length >= maxNodes) break;
      const node = describe(parent, item, ++order);
      nodes.push(node);
      index.set(node.id, { el, node, item });
    }
  }
  function visibility(id, cache) {
    const el = index.get(id)?.el;
    if (!el?.isConnected) return null;
    const { visible } = domVisibility(el, cache);
    return { localVisible: true, visible, hiddenByParent: !visible };
  }
  function inspect(id) {
    const row = index.get(id);
    if (!row?.el.isConnected) return null;
    const { el, node, item } = row;
    return { ...node, ...visibility(id), bounds: bounds(el, el.getBoundingClientRect(), item) };
  }
  function pick(el, x, y, all = false) {
    const items = paused && states.get(el)?.items;
    if (!items?.length) return all ? [] : undefined;
    const rect = el.getBoundingClientRect();
    x = ((x - rect.x) * el.width) / rect.width;
    y = ((y - rect.y) * el.height) / rect.height;
    const hits = all ? [] : undefined;
    for (let i = items.length - 1; i >= 0; --i) {
      const r = items[i];
      if (x >= r.left && y >= r.top && x < r.right && y < r.bottom && index.has(r.id)) {
        if (!all) return r.id;
        hits.push(r.id);
      }
    }
    return hits;
  }
  return {
    append,
    frameNodes,
    inspect,
    visibility,
    pick,
    pickAll: (el, x, y) => pick(el, x, y, true),
    reset: () => index.clear(),
    get active() {
      return index.size > 0;
    },
    observe(callback) {
      changed = callback;
    },
    pause(value) {
      paused = value;
      if (
        index.size ||
        (paused && Array.from(document.querySelectorAll('canvas')).some((el) => states.has(el)))
      )
        changed?.();
      if (!paused) index.clear();
    },
  };
}
