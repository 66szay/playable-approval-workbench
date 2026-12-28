import { elementIds } from './state-2d-ids.js';
import { recordedDomGizmo } from './state-2d-edit.js';

// Supplement a declared container with individual controls and visual leaves.
// A button owns its decorative descendants. Recording both its image and its
// hit target as unrelated objects would make it impossible to move as a unit.
const controls = 'button,a[href],[role="button"],[role="option"],[role="listitem"],[data-id],[data-review-id]';
const leaves = controls + ',[data-node-name],[data-review-name],img,canvas';
const excluded =
  'script,style,template,iframe,object,embed,input,textarea,select,[role=textbox],[contenteditable]';

function allowed(el, body) {
  return el && body.contains(el) && !el.isContentEditable && !el.closest(excluded);
}

function manifest() {
  const node = document.getElementById('playable-workbench');
  if (node?.localName !== 'script' || node.type !== 'application/json' || node.textContent.length > 2097152)
    return;
  try {
    const { nodes } = JSON.parse(node.textContent);
    if (Array.isArray(nodes)) return new Map(nodes.map((n) => [n.id, n.selector]));
  } catch {
    // A custom game may use an unrelated convention for its metadata.
  }
}

function leafName(el, index) {
  const text =
    el.getAttribute('data-review-name') ||
    el.getAttribute('data-node-name') ||
    el.getAttribute('aria-label') ||
    el.getAttribute('alt') ||
    el.id;
  return text?.trim().slice(0, 160) || (el.classList?.[0] || el.localName) + ' ' + index;
}

// Most board pieces only translate. Avoid multiplying the same ancestor
// matrices for every cell unless they actually change a handle's axes.
function transformed(el, cache) {
  if (!el) return false;
  if (cache.has(el)) return cache.get(el);
  const css = getComputedStyle(el);
  const changed =
    (css.rotate && css.rotate !== 'none') ||
    (css.scale && css.scale !== 'none') ||
    (css.zoom && css.zoom !== '1' && css.zoom !== 'normal') ||
    (css.transform && css.transform !== 'none' && !css.transform.startsWith('matrix(1, 0, 0, 1, ')) ||
    transformed(el.parentElement, cache);
  cache.set(el, changed);
  return changed;
}

// The CSS transform is the baseline used by layout.transformDom on the inert
// copy. Authored custom vectors often express just a delta on top of the CSS.
function row(el, entry, item, visibility, treeOrder, cache) {
  const layout = window.__reviewDOMLayout;
  const dom = layout?.domVisibility(el, cache.visibility);
  const visible = visibility.visible !== false && dom?.visible !== false;
  const rect = visible && el.getBoundingClientRect();
  const css = getComputedStyle(el);
  const node = {
    id: entry.id,
    kind: 'dom',
    parentId: entry.parentId,
    name: item?.name ?? entry.name,
    path: item?.path ?? entry.path,
    components: item?.components ?? entry.components,
    scripts: item?.scripts ?? entry.scripts,
    localVisible: visibility.localVisible !== false && dom?.localVisible !== false,
    hiddenByParent: !!(dom?.hiddenByParent || visibility.hiddenByParent),
    visible,
    treeOrder,
  };
  if (css.pointerEvents === 'none') node.passThrough = true;
  // Preserve opt-in scalar fields without invoking a game-provided getter.
  const state = Object.getOwnPropertyDescriptor(item || entry, 'reviewState');
  if (state && 'value' in state) node.reviewState = state.value;
  let project = false;
  if (rect?.width && rect.height) {
    node.bounds = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
    const [x, y] = (css.transformOrigin || '').split(/\s+/).map(parseFloat);
    project =
      Math.abs(x - rect.width / 2) > 0.5 ||
      Math.abs(y - rect.height / 2) > 0.5 ||
      transformed(el, cache.axes);
  }
  return {
    node,
    passThrough: !!node.passThrough,
    z: Number(css.zIndex) || 0,
    details: {
      inspect() {
        const pose = css.transform !== 'none' && layout?.readTransform(el).value;
        Object.assign(node, pose || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
      },
      project: project ? () => recordedDomGizmo(el, rect, node) : undefined,
    },
  };
}

export function createCustomDomHistory() {
  const identities = new WeakMap();
  let serial = 0,
    selectors,
    previous = [];
  function collect(entries, live = false) {
    const body = globalThis.document?.body;
    if (!body || typeof WeakRef !== 'function') return;
    // Re-query authored selectors on each sample. A previously matching node
    // can remain attached while its selector starts matching a replacement.
    // A live inspection shares identities, never the recorder's association
    // between captured elements and the inert historical presentation.
    if (!live) {
      for (const [ref, id] of previous) {
        const el = ref.deref();
        if (el && elementIds.get(el) === id) elementIds.delete(el);
      }
      previous = [];
    }
    const owners = new Map(),
      byId = new Map(),
      cache = { visibility: new WeakMap(), axes: new WeakMap() };
    const reserved = new Set(entries.map((entry) => entry.id));
    function register(el, id) {
      if (live) return;
      previous.push([new WeakRef(el), id]);
      elementIds.set(el, id);
    }
    for (const entry of entries) {
      if (!entry.selector) selectors ||= manifest() || new Map();
      const selector = entry.selector || selectors.get(entry.id);
      if (typeof selector !== 'string' || !selector || selector.length > 1024) continue;
      let el;
      try {
        el = document.querySelector(selector);
      } catch {
        continue;
      }
      if (!allowed(el, body) || owners.has(el)) continue;
      register(el, entry.id);
      const binding = { el, entry, children: [] };
      owners.set(el, binding);
      byId.set(entry.id, binding);
    }
    if (!owners.size) return;
    const collection = {
      byId,
      partial: false,
      describe: (binding, item, visibility, i) => row(binding.el, binding.entry, item, visibility, i, cache),
    };
    let count = 0;
    for (const el of body.querySelectorAll(live ? controls : leaves)) {
      if (++count > 512) {
        collection.partial = true;
        break;
      }
      if (owners.has(el) || !allowed(el, body)) continue;
      if (live && (el.closest('[aria-hidden="true"]') || getComputedStyle(el).pointerEvents === 'none'))
        continue;
      let parent = el.parentElement;
      while (parent && !owners.has(parent) && !parent.matches(controls)) parent = parent.parentElement;
      const owner = owners.get(parent);
      if (!owner || parent.matches('button,a[href],[role="button"]')) continue;
      const key = el.getAttribute('data-review-id') ?? el.getAttribute('data-id');
      let token = identities.get(el);
      if (!token || token.key !== key || reserved.has(token.id)) {
        let id;
        do id = 'custom-dom:' + ++serial;
        while (reserved.has(id));
        identities.set(el, (token = { id, key }));
      }
      const name = leafName(el, owner.children.length + 1);
      const entry = {
        id: token.id,
        name,
        path: (owner.entry.path || owner.entry.name || owner.entry.id) + '/' + name,
        parentId: owner.entry.id,
        components: [el.localName, el.classList?.[0]].filter(Boolean),
      };
      if (live) {
        // No editable pose on inferred live nodes. Only trust a paused
        // control while the same DOM element still owns the same data ID.
        owner.children.push({
          el,
          entry: { ...entry, kind: 'dom', liveControl: true },
          current: () => allowed(el, body) && owner.el.contains(el) &&
            (el.getAttribute('data-review-id') ?? el.getAttribute('data-id')) === key,
        });
      } else {
        register(el, entry.id);
        owner.children.push(row(el, entry, null, {}, entries.length + count, cache));
      }
    }
    return collection;
  }
  return collect;
}
