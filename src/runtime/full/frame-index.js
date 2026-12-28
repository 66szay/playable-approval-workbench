// Keep history independent of live objects. Never copy arbitrary game data,
// HTML, event handlers or mutable references into the trace.
const text = (value, size) => (typeof value === 'string' ? value.slice(0, size) : '');
const labels = (values) =>
  Array.isArray(values)
    ? values
        .slice(0, 12)
        .map((s) => text(s, 80))
        .filter(Boolean)
    : [];
const validId = (value) =>
  Number.isFinite(value) || (typeof value === 'string' && value.length > 0 && value.length <= 256);

// Games may opt in to reporting a few public scalar fields. Do not evaluate
// getters or traverse nested game objects when taking the sample.
function publicState(state) {
  if (!state || typeof state !== 'object') return;
  const proto = Object.getPrototypeOf(state);
  if (proto !== Object.prototype && proto !== null) return;
  const result = {};
  let count = 0,
    checked = 0;
  for (const key in state) {
    if (++checked > 48 || count >= 12) break;
    if (
      !key ||
      key.length > 48 ||
      key.startsWith('_') ||
      /constructor|prototype|passw|secret|token|cookie|auth|credential|api.?key|email|phone|密码|令牌|手机|邮箱/i.test(
        key,
      )
    )
      continue;
    const value = Object.getOwnPropertyDescriptor(state, key)?.value;
    if (Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string') {
      result[key] = typeof value === 'string' ? text(value, 96) : value;
      count++;
    }
  }
  return count ? result : undefined;
}

// Keep just the finite projected axes needed for a transformed object. Never
// serialize the game inspector's object or an arbitrary nested array.
function projection(gizmo) {
  const pair = (v) =>
    Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1])
      ? [v[0], v[1]]
      : null;
  const origin = pair(gizmo?.origin);
  if (!origin) return;
  const result = { origin };
  for (const key of ['moveAxes', 'scaleAxes']) {
    const axes = gizmo[key];
    if (Array.isArray(axes) && axes.length === 3) {
      const copy = [pair(axes[0]), pair(axes[1]), pair(axes[2])];
      if (copy.every(Boolean)) result[key] = copy;
    }
  }
  const rings = gizmo.rotationRings;
  if (Array.isArray(rings) && rings.length === 3) {
    result.rotationRings = [0, 1, 2].map((i) => {
      const ring = rings[i];
      if (!Array.isArray(ring) || ring.length !== 2) return null;
      const a = pair(ring[0]),
        b = pair(ring[1]);
      return a && b ? [a, b] : null;
    });
  }
  return result;
}

export function sanitizeFrameNode(node, entry = node) {
  if (!node || !validId(node.id ?? entry.id)) return null;
  const id = node.id ?? entry.id;
  const name = text(node.name ?? entry.name, 160) || String(id);
  const result = {
    id,
    name,
    path: text(node.path ?? entry.path, 512) || name,
    kind: text(node.kind ?? entry.kind, 48) || 'node',
    components: labels(node.components ?? entry.components),
    visible: (node.visible ?? entry.visible) !== false,
  };
  const parentId = node.parentId ?? entry.parentId,
    scripts = node.scripts ?? entry.scripts;
  if (validId(parentId)) result.parentId = parentId;
  if (node.kind === 'dom' && node.passThrough === true) result.passThrough = true;
  if (Number.isSafeInteger(node.treeOrder) && node.treeOrder >= 0) result.treeOrder = node.treeOrder;
  if (typeof node.rotationOrder === 'string' && /^(XYZ|XZY|YXZ|YZX|ZXY|ZYX)$/.test(node.rotationOrder))
    result.rotationOrder = node.rotationOrder;
  if (scripts?.length) result.scripts = labels(scripts);
  for (const key of ['localVisible', 'hiddenByParent', 'active']) {
    const value = node[key] ?? entry[key];
    if (typeof value === 'boolean') result[key] = value;
  }
  for (const key of ['position', 'rotation', 'scale', 'worldPosition']) {
    const v = node[key] ?? entry[key];
    if (Array.isArray(v) && v.length === 3 && [v[0], v[1], v[2]].every(Number.isFinite))
      result[key] = [v[0], v[1], v[2]];
  }
  if (node.bounds ?? entry.bounds) {
    const { x, y, w, h } = node.bounds ?? entry.bounds;
    if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) result.bounds = { x, y, w, h };
  }
  if (node.lens) {
    const { key, value } = node.lens;
    if (['orthoHeight', 'fov'].includes(key) && Number.isFinite(value)) result.lens = { key, value };
  }
  if (node.instance) {
    const { batch, index, total } = node.instance;
    if ([batch, index, total].every(Number.isSafeInteger)) result.instance = { batch, index, total };
  }
  const descriptor =
    Object.getOwnPropertyDescriptor(node, 'reviewState') ??
    (node === entry ? undefined : Object.getOwnPropertyDescriptor(entry, 'reviewState'));
  const state = publicState(descriptor?.value);
  if (state) result.reviewState = state;
  if (result.worldPosition || result.kind === 'dom') {
    const gizmo = projection(Object.getOwnPropertyDescriptor(node, 'gizmo')?.value);
    if (gizmo) result.gizmo = gizmo;
  }
  return result;
}

// Adapters visit front to back. Reserve the parent chain of foreground hits
// first, then spend the rest on hidden and non-rendering nodes. Keep the
// original paint order for hits and an independent treeOrder for the editor.
export function captureFrameIndex(scene, viewport) {
  if (scene.kind === 'cocos' || (scene.worldAvailable && scene.kind !== 'custom') || !scene.active.frameNodes)
    return null;
  const rows = [],
    byId = new Map();
  let used = 64,
    count = 0,
    draws = 0,
    partial = false;
  try {
    const incomplete = scene.active.frameNodes((raw, entry = raw, details) => {
      const id = raw?.id ?? entry?.id;
      if (!validId(id) || byId.has(id)) {
        partial = true;
        return true;
      }
      if (rows.length >= 256 || (raw.kind === 'canvas-draw' && ++draws > 64)) return false;
      const b = raw.bounds ?? entry.bounds;
      const hit =
        (details?.visible ?? raw.visible ?? entry.visible) !== false &&
        b &&
        b.w > 0 &&
        b.h > 0 &&
        b.x < viewport.width &&
        b.y < viewport.height &&
        b.x + b.w > 0 &&
        b.y + b.h > 0;
      const row = { raw, entry, details, hit };
      rows.push(row);
      byId.set(id, row);
      return true;
    });

    // A manifest may describe a whole board as one DOM layer. Leave room
    // for its individually selectable children without expanding other logs.
    const manifest = scene.kind === 'custom' && rows.some(({ raw }) => raw.kind === 'dom');
    const limit = manifest ? 192 : 64;
    const budget = manifest ? 192 * 1024 : 32 * 1024;
    function keep(row) {
      if (row.seen) return !!row.node;
      row.seen = true;
      if (count >= limit) return false;
      const { raw, entry, details } = row;
      const parent = byId.get(raw.parentId ?? entry.parentId);
      if (parent && (!keep(parent) || count >= limit)) return false;
      // DOM handler discovery and matrix decomposition are deferred until
      // this node has a chance to fit in the bounded index.
      details?.inspect?.();
      const node = sanitizeFrameNode(raw, entry);
      if (!node) return false;
      if (details?.treeOrder != null) node.treeOrder = details.treeOrder;
      if (details?.visible === false) node.visible = false;
      if (details?.hiddenByParent) node.hiddenByParent = true;
      if (details?.localVisible !== undefined) node.localVisible = details.localVisible;
      if (!node.visible || !row.hit) delete node.bounds;
      if (!raw.path && !entry.path && parent) node.path = text(parent.node.path + '/' + node.name, 512);
      const size = 2 * (JSON.stringify(node).length + 1);
      if (used + size > budget) return false;
      used += size;
      row.node = node;
      count++;
      return true;
    }
    for (const row of rows) if (row.hit && !keep(row)) partial = true;
    for (const row of rows) if (!row.hit && !keep(row)) partial = true;
    // Optional DOM handles use only the space left after all hit regions and
    // ancestors are reserved. Never displace an object to store its axes.
    for (const { node, details } of rows) {
      if (used + 256 > budget) break;
      if (node?.kind !== 'dom' || !node.bounds || !details?.project) continue;
      const gizmo = projection(details.project());
      if (!gizmo) continue;
      const size = 2 * (JSON.stringify(gizmo).length + 9);
      if (used + size > budget) continue;
      node.gizmo = gizmo;
      used += size;
    }
    const nodes = rows
      .reverse()
      .map((row) => row.node)
      .filter(Boolean);
    return nodes.length ? { nodes, partial: partial || !!incomplete } : null;
  } catch {
    // A broken inspection hook must never interrupt playback or capture.
    return null;
  }
}

// Skip expensive inspection on ordinary intermediate images only if the
// replay log can reconstruct them. Never substitute an adjacent frame's data.
export function createIndexSampler(now, read) {
  let next = 0;
  return (info, input) => {
    const start = now();
    if (!info.stateOnly && info.replay && !info.stop && !input && start < next) return;
    const index = read(info.viewport);
    const data = index ? JSON.stringify(index) : undefined;
    const cost = now() - start;
    next = cost > 4 ? start + Math.min(1500, Math.max(250, cost * 40)) : 0;
    return data;
  };
}
