import { sanitizeFrameNode } from './frame-index.js';

// The recorder itself survives many seeks. Cache only lists owned by a
// specific presentation, never a recorder, serial or engine object ID.
const trees = new WeakMap();
const labels = new WeakMap();

// Keep the backmost hit even when a dense scene exceeds the message budget.
export function limitHits(hits) {
  return hits.length <= 32 ? hits : [...hits.slice(0, 31), hits.at(-1)];
}

export function historyHits(candidates) {
  const hits = limitHits(candidates).map((node) => sanitizeFrameNode(node)).filter(Boolean);
  return { node: hits[0] ?? null, hits };
}

export function historyDetails(inspect, pick) {
  const details = new Map();
  let lastX, lastY, lastId;
  function read(id) {
    if (id == null) return null;
    if (details.has(id)) return details.get(id);
    const item = inspect(id);
    if (!item) return null;
    if (details.size >= 64) details.delete(details.keys().next().value);
    details.set(id, item);
    return item;
  }
  return {
    inspect: read,
    pick(x, y) {
      if (x !== lastX || y !== lastY) {
        lastId = pick(x, y);
        lastX = x;
        lastY = y;
      }
      return read(lastId);
    },
  };
}

// Enumeration is intentionally cheap. Projection, ray bounds and game-specific
// properties are requested only for the selection, never for every tree row.
export function queryHistory(reader, { action, ids }) {
  if (!reader) return [];
  const result = [],
    seen = new Set();
  if (action === 'inspect') {
    if (!Array.isArray(ids)) return [];
    for (const id of ids.slice(0, 32)) {
      if (seen.has(id) || !(Number.isFinite(id) || (typeof id === 'string' && id.length <= 256))) continue;
      seen.add(id);
      const item = reader.inspect(id);
      if (item && item.id === id) result.push(sanitizeFrameNode(item));
    }
    return result.filter(Boolean);
  }
  if (action !== 'tree') return [];
  const list = reader.nodes();
  const cached = trees.get(list);
  if (cached) return cached;
  let chars = 0;
  for (const node of list.slice(0, 10000)) {
    if (!node || seen.has(node.id)) continue;
    const old = labels.get(node);
    if (old) {
      if ((chars += old.size) > 2 * 1024 * 1024) break;
      seen.add(old.item.id);
      result.push(old.item);
      continue;
    }
    const {
      id,
      parentId,
      name,
      path,
      kind,
      components,
      scripts,
      active,
      visible,
      localVisible,
      hiddenByParent,
    } = node;
    const item = sanitizeFrameNode({
      id,
      parentId,
      name,
      path,
      kind,
      components,
      scripts,
      active,
      visible,
      localVisible,
      hiddenByParent,
    });
    if (!item) continue;
    const start = chars;
    chars += item.name.length + item.path.length + String(item.id).length + String(item.parentId).length;
    for (const label of item.components) chars += label.length;
    if (item.scripts) for (const label of item.scripts) chars += label.length;
    if (chars > 2 * 1024 * 1024) break;
    if (Object.isFrozen(node)) labels.set(node, { item, size: chars - start });
    seen.add(id);
    result.push(item);
  }
  if (Object.isFrozen(list)) trees.set(list, result);
  return result;
}
