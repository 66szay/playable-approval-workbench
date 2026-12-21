import { domGizmo } from './dom-gizmo.js';

const fields = ['position', 'rotation', 'scale'];
const vector = (v) => Array.isArray(v) && v.length === 3 && [v[0], v[1], v[2]].every(Number.isFinite);
const identity = [1, 0, 0, 1, 0, 0];

// DOM geometry is in iframe pixels. Historical bounds and axes use the
// recording viewport, even after the user resizes the preview.
export function recordedDomGizmo(el, rect, node, dx = 1, dy = 1, x = 0, y = 0) {
  try {
    const g = domGizmo(el, rect, node);
    if (!g) return;
    const round = (n) => {
      if (!Number.isFinite(n)) throw Error('projection');
      return Math.round(n * 1e6) / 1e6;
    };
    const axis = ([u, v]) => [round(u * dx), round(v * dy)];
    const origin = axis([g.origin[0] - x, g.origin[1] - y]);
    const moveAxes = g.moveAxes.map(axis);
    // The host already supplies centered, untransformed 2D axes.
    if (
      moveAxes[0][0] === 1 &&
      !moveAxes[0][1] &&
      !moveAxes[1][0] &&
      moveAxes[1][1] === 1 &&
      !moveAxes[2][0] &&
      !moveAxes[2][1] &&
      !node.rotation[0] &&
      !node.rotation[1] &&
      Math.abs(g.origin[0] - rect.x - rect.width / 2) < 0.5 &&
      Math.abs(g.origin[1] - rect.y - rect.height / 2) < 0.5
    )
      return;
    return {
      origin,
      moveAxes,
      scaleAxes: g.scaleAxes.map(axis),
      rotationRings: g.rotationRings.map((pair) => pair.map(axis)),
    };
  } catch {
    // Optional handles must not invalidate the frame or its hit regions.
  }
}

// Transform a draw around its own center in CSS units, then convert back to
// the original backing pixels. This also works for a non-square pixel scale.
function drawMatrix({ hit, canvas }, edit) {
  if (edit.localVisible === false) return null;
  const { sx, sy } = canvas;
  const [dx, dy] = edit.position || [0, 0];
  const [kx, ky] = edit.scale || [1, 1];
  const angle = ((edit.rotation?.[2] || 0) * Math.PI) / 180;
  const x = (hit.left + hit.right) / 2,
    y = (hit.top + hit.bottom) / 2;
  const a = Math.cos(angle) * kx,
    b = (Math.sin(angle) * kx * sx) / sy,
    c = (-Math.sin(angle) * ky * sy) / sx,
    d = Math.cos(angle) * ky;
  return [a, b, c, d, x + dx / sx - x * a - y * c, y + dy / sy - x * b - y * d];
}

// Use the reconstructed canvas and its ancestors, including the preview's
// viewport scale. No element of the running game is consulted during edits.
function canvasProjection({ el, sx, sy, row }, rect) {
  if (!rect.width || !rect.height) return () => rect;
  const { width, height } = row.drawing;
  const axes = domGizmo(el, rect, { rotation: [0, 0, 0] }).moveAxes;
  const style = getComputedStyle(el);
  const m = style.transform === 'none' ? new DOMMatrix() : new DOMMatrix(style.transform);
  function project(x, y, axis) {
    x = (x - width / 2) * sx;
    y = (y - height / 2) * sy;
    return (
      (m.m11 * x + m.m21 * y) * axes[0][axis] +
      (m.m12 * x + m.m22 * y) * axes[1][axis] +
      (m.m13 * x + m.m23 * y) * axes[2][axis]
    );
  }
  return (hit, [a, b, c, d, e, f] = identity) => {
    let left = Infinity,
      top = Infinity,
      right = -Infinity,
      bottom = -Infinity;
    for (const x of [hit.left, hit.right]) {
      for (const y of [hit.top, hit.bottom]) {
        const u = Math.min(width, Math.max(0, a * x + c * y + e));
        const v = Math.min(height, Math.max(0, b * x + d * y + f));
        const px = project(u, v, 0),
          py = project(u, v, 1);
        left = Math.min(left, px);
        top = Math.min(top, py);
        right = Math.max(right, px);
        bottom = Math.max(bottom, py);
      }
    }
    return {
      x: rect.x + rect.width / 2 + left,
      y: rect.y + rect.height / 2 + top,
      width: right - left,
      height: bottom - top,
    };
  };
}

function applyElement(layout, { node, el, row }, edit, previous) {
  const desired = edit?.localVisible ?? node.localVisible;
  const toggle = desired !== (previous?.localVisible ?? node.localVisible);
  if (toggle && desired) layout.setDomVisible(el, true);
  if (fields.some((k) => edit?.[k] || previous?.[k])) {
    const values = Object.fromEntries(fields.map((k) => [k, edit?.[k] ?? node[k]]));
    const changed = fields.some((k) => values[k].some((n, i) => n !== node[k][i]));
    if (row.svg && row.tag !== 'svg' && !row.style.transform) {
      el.style.transformBox = changed ? 'fill-box' : row.style.transformBox || '';
      el.style.transformOrigin = changed ? 'center' : row.style.transformOrigin || '';
    }
    if (
      desired &&
      !row.svg &&
      row.style.display === 'inline' &&
      !row.drawing &&
      !row.image &&
      !row.source &&
      !row.raster
    )
      el.style.display = changed ? 'inline-block' : 'inline';
    layout.transformDom(el, values);
  }
  if (toggle && !desired) layout.setDomVisible(el, false);
}

export function createPresentationEdits(state, view, paint) {
  const layout = window.__reviewDOMLayout;
  if (!state.objectData || !layout) return;
  let index;
  try {
    index = new Map(JSON.parse(state.objectData).nodes.map((node) => [node.id, node]));
  } catch {
    return;
  }
  const targets = new Map();
  let previous = new Map();
  function register(row, el) {
    const node = index.get(row.id);
    if (node?.kind !== 'dom' || !fields.every((key) => vector(node[key]))) return;
    const element = { node, row, el };
    targets.set(row.id, element);
    if (!row.drawing) return;
    const { width, height, ops } = row.drawing;
    element.sx = (parseFloat(row.style.width) || row.box?.w || width) / width;
    element.sy = (parseFloat(row.style.height) || row.box?.h || height) / height;
    for (const { hit } of ops) {
      if (!hit) continue;
      const item = index.get(hit.id);
      if (item?.kind === 'canvas-draw' && item.parentId === row.id)
        targets.set(hit.id, { node: item, hit, canvas: element });
    }
  }

  function measure(matrices, next) {
    const viewport = view.getBoundingClientRect();
    const dx = state.width / viewport.width,
      dy = state.height / viewport.height;
    const cache = new WeakMap(),
      projections = new Map(),
      nodes = [];
    for (const [id, target] of targets) {
      const { el, row } = target.canvas || target;
      const parent = layout.domVisibility(el, cache);
      const localVisible = target.hit ? matrices.get(id) !== null : parent.localVisible;
      const visible = parent.visible && localVisible;
      const hiddenByParent = target.hit ? !parent.visible : parent.hiddenByParent;
      const entry = { id, visible, localVisible, hiddenByParent };
      // A grouping surface with no recorded hit area must not cover its peers.
      if (visible && row !== state.body && (target.node.bounds || !target.node.visible)) {
        let rect;
        if (target.hit) {
          if (!projections.has(el))
            projections.set(el, canvasProjection(target.canvas, el.getBoundingClientRect()));
          rect = projections.get(el)(target.hit, matrices.get(id));
        } else {
          rect = el.getBoundingClientRect();
          const rotation = next.get(id)?.rotation || target.node.rotation;
          const gizmo = recordedDomGizmo(el, rect, { rotation }, dx, dy, viewport.x, viewport.y);
          if (gizmo) entry.gizmo = gizmo;
        }
        if (rect.width > 0 && rect.height > 0)
          entry.bounds = {
            x: (rect.x - viewport.x) * dx,
            y: (rect.y - viewport.y) * dy,
            w: rect.width * dx,
            h: rect.height * dy,
          };
      }
      nodes.push(entry);
    }
    return { nodes };
  }

  function apply(next, before) {
    const matrices = new Map(),
      repaint = new Set();
    for (const id of new Set([...before.keys(), ...next.keys()])) {
      const target = targets.get(id);
      if (target.hit) {
        if (next.has(id)) matrices.set(id, drawMatrix(target, next.get(id)));
        repaint.add(target.canvas);
      } else applyElement(layout, target, next.get(id), before.get(id));
    }
    for (const { el, row } of repaint) paint(el, row.drawing, matrices);
    return measure(matrices, next);
  }

  function edit(edits) {
    if (!Array.isArray(edits) || edits.length > targets.size) return false;
    const next = new Map();
    for (const change of edits) {
      if (!targets.has(change?.id) || next.has(change.id)) return false;
      if (change.localVisible !== undefined && typeof change.localVisible !== 'boolean') return false;
      if (fields.some((key) => change[key] !== undefined && !vector(change[key]))) return false;
      next.set(change.id, change);
    }
    try {
      const result = apply(next, previous);
      previous = next;
      return result;
    } catch {
      try {
        apply(previous, next);
      } catch {
        // A released image may require leaving this presentation altogether.
      }
      return false;
    }
  }
  return { register, ids: () => Array.from(targets.keys()), edit };
}
