import { createCustomDomHistory } from './custom-dom-history.js';

// Adapt playableReviewScene without changing the game's own methods. Re-read
// its node list for each inspection since a game may build a new scene at any time.
const required = ['nodes', 'inspect', 'pick', 'transform'];
export const isCustomScene = (source) => required.every((key) => typeof source?.[key] === 'function');

export function createCustomAdapter(source) {
  const customVisibilityEdits = new Map();
  const collectDom = createCustomDomHistory();
  function customVisibilityReader(list) {
    const nodes = new Map(list.map((n) => [n.id, n])),
      seen = new Map();
    function read(id) {
      if (seen.has(id)) return seen.get(id);
      const n = nodes.get(id);
      if (!n) return null;
      seen.set(id, null);
      const parent = read(n.parentId);
      const explicit = typeof n.localVisible === 'boolean' ? n.localVisible : n.visible;
      const localVisible =
        typeof explicit === 'boolean'
          ? explicit
          : (customVisibilityEdits.get(id) ?? window.__PC_LAYOUT__?.nodes?.[id]?.localVisible ?? true);
      const hiddenByParent =
        typeof n.hiddenByParent === 'boolean' ? n.hiddenByParent : parent?.visible === false;
      const visible = localVisible && !hiddenByParent && n.visible !== false;
      const value = { localVisible, visible, hiddenByParent };
      seen.set(id, value);
      return value;
    }
    return read;
  }

  const visibilityReader = () => customVisibilityReader(source.nodes());

  function inspect(id) {
    const node = source.inspect(id);
    if (!node) return node;
    const result = { ...node, ...visibilityReader()(id) },
      b = node.bounds;
    // A simple 2D adapter may work directly in CSS pixels. Projected scenes
    // provide their own axes and origin in inspect(id).gizmo.
    if (!node.gizmo && b && b.w > 0 && b.h > 0 && [b.x, b.y, b.w, b.h].every(Number.isFinite)) {
      const angle = ((node.rotation?.[2] || 0) * Math.PI) / 180,
        c = Math.cos(angle),
        s = Math.sin(angle);
      result.gizmo = {
        origin: [b.x + b.w / 2, b.y + b.h / 2],
        moveAxes: [
          [1, 0],
          [0, 1],
          [0, 0],
        ],
        scaleAxes: [
          [c, s],
          [-s, c],
          [0, 0],
        ],
        rotationRings: [
          null,
          null,
          [
            [1, 0],
            [0, 1],
          ],
        ],
      };
    }
    return result;
  }

  function nodes() {
    const list = source.nodes();
    const read = customVisibilityReader(list);
    return list.map((n) => ({ ...n, ...read(n.id) }));
  }

  // Read the list once per sample. inspect() above would rebuild the entire
  // visibility tree for every node. Large worlds use on-demand reconstruction.
  function frameNodes(visit) {
    const list = source.nodes();
    if (!Array.isArray(list) || list.length > 192) return true;
    const read = customVisibilityReader(list);
    const dom = collectDom(list);
    let partial = !!dom?.partial,
      inspected = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      const visibility = read(entry.id);
      let item;
      // Hidden groups often carry transforms on their tree entry. Preserve
      // those even when the game only resolves currently rendered entities.
      if (visibility?.visible || !entry.position) {
        try {
          if (inspected++ < 96) item = source.inspect(entry.id);
          else partial = true;
        } catch {
          partial = true;
        }
      }
      if (item?.id != null && item.id !== entry.id) {
        item = null;
        partial = true;
      }
      const binding = dom?.byId.get(entry.id);
      if (binding) {
        // Preserve author ordering between groups and painted order within
        // each group. Interactive children take precedence over the container.
        const children = binding.children.sort((a, b) => a.z - b.z);
        for (let j = children.length - 1; j >= 0; j--) {
          const child = children[j];
          if (!visit(child.node, child.node, child.details)) return true;
        }
        const { node, details } = dom.describe(binding, item, visibility, i);
        if (!visit(node, node, details)) return true;
      } else if (!visit(item || entry, entry, { ...visibility, treeOrder: i })) return true;
    }
    return partial;
  }

  function setVisible(id, value) {
    source.setVisible(id, value);
    customVisibilityEdits.set(id, value);
    source.redraw?.();
  }

  return {
    nodes,
    frameNodes,
    inspect,
    // Read only the hit object. A full inspection rebuilds the visibility tree.
    preview: (id) => source.inspect(id),
    visibilityReader,
    get setVisible() {
      return typeof source.setVisible === 'function' ? setVisible : undefined;
    },
    pick: (x, y) => source.pick(x, y),
    transform: (id, changes, batch) => source.transform(id, changes, batch),
    pause: (value) => source.pause?.(value),
    redraw: () => source.redraw?.(),
  };
}
