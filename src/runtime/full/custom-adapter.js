import { createCustomDomHistory } from './custom-dom-history.js';
import { hitContainers } from './pick-layers.js';

// Adapt playableReviewScene without changing the game's own methods. Re-read
// its node list for each inspection since a game may build a new scene at any time.
const required = ['nodes', 'inspect', 'pick', 'transform'];
export const isCustomScene = (source) => required.every((key) => typeof source?.[key] === 'function');

export function createCustomAdapter(source) {
  const customVisibilityEdits = new Map();
  const collectDom = createCustomDomHistory();
  let live;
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

  function controlVisibility(control, read, cache) {
    if (!control.current()) return null;
    const dom = window.__reviewDOMLayout?.domVisibility(control.el, cache);
    const hiddenByParent = !!dom?.hiddenByParent || read(control.entry.parentId)?.visible === false;
    return {
      localVisible: dom?.localVisible !== false,
      visible: !hiddenByParent && dom?.visible !== false,
      hiddenByParent,
    };
  }

  function visibilityReader() {
    const read = customVisibilityReader(source.nodes());
    if (!live?.controls.size) return read;
    const cache = new WeakMap();
    return (id) => {
      const control = live?.controls.get(id);
      return control ? controlVisibility(control, read, cache) : read(id);
    };
  }

  function inspectControl(control) {
    const visibility = controlVisibility(control, live.read, new WeakMap());
    if (!visibility) return null;
    const node = { ...control.entry, ...visibility };
    const rect = node.visible && control.el.getBoundingClientRect();
    if (rect?.width && rect.height)
      node.bounds = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    return node;
  }

  function inspect(id) {
    const control = live?.controls.get(id);
    if (control) return inspectControl(control);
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

  // Only the paused editor sees inferred controls. Keep the manifest,
  // approvals, gameplay and replay queries on the game's original contract.
  function treeNodes(paused2D) {
    live = null;
    const list = nodes();
    if (!paused2D || list.length > 192) return list;
    const dom = collectDom(list, true);
    if (!dom) return list;
    const read = customVisibilityReader(list), cache = new WeakMap();
    const ids = new Map(), controls = new Map(), result = [];
    for (const n of list) {
      const binding = dom.byId.get(n.id);
      result.push(binding ? { ...n, domLayers: true } : n);
      if (!binding) continue;
      ids.set(binding.el, n.id);
      for (const child of binding.children) {
        const visibility = controlVisibility(child, read, cache);
        if (!visibility) continue;
        controls.set(child.entry.id, child);
        ids.set(child.el, child.entry.id);
        result.push({ ...child.entry, ...visibility });
      }
    }
    live = { ids, controls, read, bindings: dom.byId };
    return result;
  }

  function domHits(x, y, read) {
    const stack = [], cache = new WeakMap();
    for (const el of document.elementsFromPoint(x, y)) {
      const id = live.ids.get(el);
      if (id == null || getComputedStyle(el).pointerEvents === 'none') continue;
      const control = live.controls.get(id);
      if (control) {
        if (!controlVisibility(control, read, cache)?.visible) continue;
      } else if (!read(id)?.visible || window.__reviewDOMLayout?.domVisibility(el, cache)?.visible === false)
        continue;
      stack.push(id);
    }
    return stack;
  }

  function pickLive(x, y) {
    const picked = source.pick(x, y);
    if (!live?.bindings.has(picked)) return picked;
    // A projected, canvas or otherwise custom hit remains authoritative.
    // Only augment DOM hits using actual paint order and clipping.
    const stack = domHits(x, y, live.read);
    if (!stack.length) return null;
    // Respect a game's custom priority unless an actual control sits above
    // its declared owner, or a pointer-transparent layer was picked.
    const index = stack.indexOf(picked);
    if (index < 0) return stack[0];
    const first = live.controls.get(stack[0]);
    return first && live.bindings.get(picked).el.contains(first.el) ? stack[0] : picked;
  }

  function pickAll(x, y, cycle = false) {
    const list = source.nodes(),
      read = customVisibilityReader(list),
      dom = new Set(live ? domHits(x, y, read) : []),
      hits = new Set();
    function add(id) {
      if (typeof id !== 'string' && !Number.isFinite(id)) return;
      if (live?.bindings.has(id) ? dom.has(id) : read(id)?.visible) hits.add(id);
    }
    let exact;
    try {
      exact = source.pickAll?.(x, y);
    } catch {
      // An optional multi-hit hook must not break the standard scene contract.
    }
    if (Array.isArray(exact)) {
      for (let i = 0; i < exact.length && i < 10000; i++) {
        const hit = exact[i];
        if (hit?.visible !== false) add(hit?.id ?? hit);
      }
    } else {
      const picked = source.pick(x, y);
      if (!live?.bindings.has(picked)) add(picked);
      for (const id of dom) hits.add(id);
      // Projected/custom shapes have no browser hit list. Supplement the
      // game's precise front hit with visible bounds in reverse draw order.
      // Bound calls into game code, as in frameNodes, and ignore stale items.
      let inspections = 0;
      const boundsHits = [];
      for (const entry of list) {
        const id = entry.id;
        if (hits.has(id) || live?.bindings.has(id) || !read(id)?.visible) continue;
        try {
          const item = entry.bounds ? entry : inspections++ < 96 ? source.inspect(id) : null;
          if (!item || item.visible === false || (item.id != null && item.id !== id)) continue;
          const b = item.bounds;
          if (b && [b.x, b.y, b.w, b.h].every(Number.isFinite) &&
              x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h)
            boundsHits.push(id);
        } catch {
          // A node may have been recycled in between nodes() and inspect().
        }
      }
      for (const id of boundsHits.reverse()) add(id);
    }
    if (cycle) return [...hits];
    const parents = new Map(list.map((entry) => [entry.id, entry.parentId]));
    const containers = hitContainers(hits, (id) => live?.controls.get(id)?.entry.parentId ?? parents.get(id));
    return [...hits].filter((id) => !containers.has(id) && !(live && live.bindings.get(id)?.el === document.body));
  }

  // Read the list once per sample. inspect() above would rebuild the entire
  // visibility tree for every node. Large worlds use on-demand reconstruction.
  function frameNodes(visit) {
    const list = source.nodes();
    if (!Array.isArray(list) || list.length > 192) return true;
    const read = customVisibilityReader(list);
    const dom = collectDom(list);
    // The index visits front to back. Keep pointer-transparent overlays in
    // the hit stack for cycling and editing, behind pointer targets even when
    // their group was declared last. The hierarchy still uses treeOrder.
    const overlays = [];
    function visitDom(row) {
      if (!row.passThrough) return visit(row.node, row.node, row.details);
      overlays.push(row);
      return true;
    }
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
          if (!visitDom(children[j])) return true;
        }
        if (!visitDom(dom.describe(binding, item, visibility, i))) return true;
      } else if (!visit(item || entry, entry, { ...visibility, treeOrder: i })) return true;
    }
    for (const { node, details } of overlays) {
      if (!visit(node, node, details)) return true;
    }
    return partial;
  }

  function setVisible(id, value) {
    if (live?.controls.has(id)) throw Error('临时控件仅可批注');
    source.setVisible(id, value);
    customVisibilityEdits.set(id, value);
    source.redraw?.();
  }

  return {
    nodes,
    treeNodes,
    pickLive,
    pickAll,
    frameNodes,
    inspect,
    // Read only the hit object. A full inspection rebuilds the visibility tree.
    preview: (id) => live?.controls.has(id) ? inspectControl(live.controls.get(id)) : source.inspect(id),
    visibilityReader,
    get setVisible() {
      return typeof source.setVisible === 'function' ? setVisible : undefined;
    },
    pick: (x, y) => source.pick(x, y),
    transform(id, changes, batch) {
      if (live?.controls.has(id)) throw Error('临时控件仅可批注');
      return source.transform(id, changes, batch);
    },
    pause(value) {
      if (!value) live = null;
      source.pause?.(value);
    },
    redraw: () => source.redraw?.(),
  };
}
