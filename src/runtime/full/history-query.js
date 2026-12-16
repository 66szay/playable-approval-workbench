import { sanitizeFrameNode } from './frame-index.js';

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
  let chars = 0;
  for (const node of reader.nodes().slice(0, 10000)) {
    if (!node || seen.has(node.id)) continue;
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
    chars += item.name.length + item.path.length + String(item.id).length + String(item.parentId).length;
    for (const label of item.components) chars += label.length;
    if (item.scripts) for (const label of item.scripts) chars += label.length;
    if (chars > 2 * 1024 * 1024) break;
    seen.add(id);
    result.push(item);
  }
  return result;
}
