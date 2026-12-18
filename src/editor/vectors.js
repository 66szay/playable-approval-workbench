import { finite } from '../host/values.js';

const fields = { position: '位置', rotation: '旋转 °', scale: '缩放' };
const axes = ['X', 'Y', 'Z'];
const vectors = (node) => Object.fromEntries(Object.keys(fields).map((key) => [key, node[key].slice()]));
const editable = (node) =>
  node &&
  Object.keys(fields).every(
    (key) => Array.isArray(node[key]) && node[key].length === 3 && node[key].every(finite),
  );
const sameVectors = (a, b) =>
  Object.keys(fields).every((k) => a[k].every((v, i) => Math.abs(v - b[k][i]) <= 1e-7));
export function transformSpace(node) {
  if (node.kind === 'canvas-draw') return 'canvas-css';
  if (node.kind === 'webgl-draw' && !node.components?.includes('Three.js')) return 'render';
  return 'local';
}
// Applying a group gesture to both parent and child would double its effect.
export function topLevelSelected({ selectedIds, nodeIndex }) {
  return new Set(
    [...selectedIds].filter((id) => {
      const seen = new Set([id]);
      let parent = nodeIndex.get(id)?.parentId;
      while (parent != null && !seen.has(parent)) {
        if (selectedIds.has(parent)) return false;
        seen.add(parent);
        parent = nodeIndex.get(parent)?.parentId;
      }
      return true;
    }),
  );
}
// Inspector vectors are local. Preserve each member's offset, and scale about its own origin.
function groupPatch(members, primaryBefore, patch) {
  return members.map(({ target, before }) => {
    const result = { id: target.id };
    for (const [field, axisValues] of Object.entries(patch)) {
      result[field] = axisValues.map((next, i) => {
        const base = primaryBefore[field][i],
          value = before[field][i];
        if (field === 'scale' && base !== 0) return value * (next / base);
        return value + (next - base);
      });
    }
    return result;
  });
}
function gesturePayload(edit, patch, cancelled = false) {
  if (!edit.members) return { id: edit.id, ...(cancelled ? edit.before : patch) };
  const targets = edit.roots ? edit.members.filter((m) => edit.roots.has(m.target.id)) : edit.members;
  const entries = cancelled
    ? targets.map((m) => ({ id: m.target.id, ...m.before }))
    : groupPatch(targets, edit.before, patch);
  return { id: edit.id, ids: edit.members.map((m) => m.target.id), entries };
}
function groupChanges(members, nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return members.map((m) => ({ ...m, after: vectors(byId.get(m.target.id)) }));
}

export { fields, axes, vectors, editable, sameVectors, groupPatch, gesturePayload, groupChanges };
