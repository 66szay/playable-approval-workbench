// Adapt playableReviewScene without changing the game's own methods. Re-read
// its node list for each inspection since a game may build a new scene at any time.
const required = ['nodes', 'inspect', 'pick', 'transform'];
export const isCustomScene = (source) => required.every((key) => typeof source?.[key] === 'function');

export function createCustomAdapter(source) {
  const customVisibilityEdits = new Map();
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

  function setVisible(id, value) {
    source.setVisible(id, value);
    customVisibilityEdits.set(id, value);
    source.redraw?.();
  }

  return {
    nodes,
    inspect,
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
