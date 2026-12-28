import { clip } from './protocol.js';
import { domGizmo } from './dom-gizmo.js';
import { createCanvasPicks } from './canvas-picks.js';
import { elementIds } from './state-2d-ids.js';
import { recordedDomGizmo } from './state-2d-edit.js';

const hiddenTags = new Set(['SCRIPT', 'STYLE', 'META', 'LINK', 'TEMPLATE', 'NOSCRIPT', 'BASE', 'TITLE']);

function label(el) {
  const layer = window.reviewSandLayers?.describe(el);
  if (layer) return layer.name;
  const authored = sceneName(el);
  if (authored) return clip(authored, 160);
  const tag = el.localName || el.tagName;
  if (el.id) return clip(tag + '#' + el.id, 160);
  const cls = Array.from(el.classList || []).slice(0, 2);
  const title =
    el.getAttribute('aria-label') ||
    el.getAttribute('alt') ||
    el.getAttribute('title') ||
    el.getAttribute('data-id');
  return clip(tag + (cls.length ? '.' + cls.join('.') : '') + (title ? ' · ' + title : ''), 160);
}
function sceneName(el) {
  return (el.getAttribute('data-review-name') || el.getAttribute('data-node-name') || '').trim();
}
function segment(el, index) {
  return el.id || el === document.body || sceneName(el)
    ? label(el)
    : label(el) + ':nth-of-type(' + index + ')';
}
// Session DOM ids are deliberately ephemeral. Save a stable selector instead,
// anchored to the closest unique authored id. Never export the sandbox-only
// Sand R7 hit targets as modifications to unrelated pixels in the real game.
function layoutSelector(el) {
  if (window.reviewSandLayers) return null;
  const parts = [];
  for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
    if (node === document.body) {
      parts.unshift('body');
      break;
    }
    for (const attr of ['data-review-id', 'id', 'data-id', 'data-review-name', 'data-node-name']) {
      const value = node.getAttribute(attr);
      if (!value) continue;
      const selector = '[' + attr + '="' + CSS.escape(value) + '"]';
      if (document.querySelectorAll(selector).length === 1) return [selector, ...parts].join('>');
    }
    let index = 1;
    for (let p = node.previousElementSibling; p; p = p.previousElementSibling)
      if (p.localName === node.localName) index++;
    parts.unshift(CSS.escape(node.localName) + ':nth-of-type(' + index + ')');
  }
  return parts.join('>');
}
function domPath(el) {
  const parts = [];
  for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
    let index = 1;
    if (!p.id) {
      for (let prior = p.previousElementSibling; prior; prior = prior.previousElementSibling) {
        if (prior.localName === p.localName) index++;
      }
    }
    parts.unshift(segment(p, index));
  }
  return clip(parts.join('/'), 1024);
}
function componentNames(el) {
  const layer = window.reviewSandLayers?.describe(el);
  return layer ? [el.localName, layer.kind, 'Canvas 2D'] : [el.localName];
}

// Many HTML games construct hit targets after loading resources asynchronously.
// Ignore text and style churn from counters and animation loops.
export function createDomAdapter(layout) {
  const { edits, domVisibility, visibilityFields, setDomVisible, readTransform, transformDom } = layout;
  const canvas = createCanvasPicks(domVisibility);
  let worldObjects = () => null;
  const maxNodes = 10000,
    domIds = new WeakMap(),
    domIndex = new Map();
  let nodeSerial = 0;
  function weakId(el) {
    let id = domIds.get(el);
    if (!id) {
      id = 'dom:' + ++nodeSerial;
      domIds.set(el, id);
    }
    return id;
  }
  function idFor(el) {
    const id = weakId(el);
    domIndex.set(id, el);
    return id;
  }

  // Record independent hit regions in viewport CSS pixels. Do not rebuild
  // the inspector's index, read form values or retain detached DOM elements.
  function frameNodes(visit) {
    if (!document.body) return false;
    // Bail out before reading styles or forcing layout on large documents.
    if (document.body.getElementsByTagName('*').item(192)) return true;
    const layers = [],
      cache = new WeakMap(),
      seen = new WeakMap();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (el) =>
        hiddenTags.has(el.tagName.toUpperCase()) ||
        el.matches('input,select,textarea,iframe,object,embed,[role=textbox]') ||
        el.isContentEditable
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    for (let el = document.body; el; el = walker.nextNode()) {
      const parent = seen.get(el.parentElement);
      const order = (parent?.counts.get(el.localName) || 0) + 1;
      parent?.counts.set(el.localName, order);
      const path = clip((parent ? parent.path + '/' : '') + segment(el, order), 512);
      const css = getComputedStyle(el);
      const z = css.zIndex === 'auto' ? (parent?.z ?? 0) : Number(css.zIndex) || 0;
      const id = weakId(el);
      elementIds.set(el, id);
      const transformed =
        parent?.transformed ||
        (css.rotate && css.rotate !== 'none') ||
        (css.scale && css.scale !== 'none') ||
        (css.zoom && css.zoom !== '1' && css.zoom !== 'normal') ||
        (css.transform && css.transform !== 'none' && !css.transform.startsWith('matrix(1, 0, 0, 1, '));
      seen.set(el, { id, counts: new Map(), path, z, transformed });
      const visible = visibilityFields(domVisibility(el, cache));
      // The rack is a full-screen pointer-transparent grouping surface.
      // Keep its hierarchy row without hiding the board and belt underneath.
      const sandLayer = window.reviewSandLayers?.describe(el);
      const grouped = sandLayer?.kind === '候桶架';
      const rect = parent && visible.visible && !grouped ? el.getBoundingClientRect() : null;
      const node = {
        id,
        parentId: parent?.id,
        treeOrder: layers.length,
        name: label(el),
        path,
        kind: 'dom',
        components: componentNames(el),
        ...visible,
      };
      if (css.pointerEvents === 'none' && !sandLayer) node.passThrough = true;
      if (rect?.width && rect.height) node.bounds = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      let project = transformed;
      if (!project && node.bounds && css.transformOrigin) {
        const [x, y] = css.transformOrigin.split(/\s+/).map(parseFloat);
        project = Math.abs(x - rect.width / 2) > 0.5 || Math.abs(y - rect.height / 2) > 0.5;
      }
      layers.push({ el, node, rect, z, transform: css.transform, project });
    }
    // Match ordinary z-index layers and document order. Complex stacking
    // contexts, clipping and non-rectangular shapes remain approximate.
    layers.sort((a, b) => a.z - b.z);
    let partial = false;
    for (let i = layers.length - 1; i >= 0; --i) {
      const { el, node, rect, transform, project } = layers[i];
      if (!partial && el.tagName === 'CANVAS' && node.bounds && canvas.frameNodes(el, node, rect, visit))
        partial = true;
      if (
        !visit(node, node, {
          project: project ? () => recordedDomGizmo(el, rect, node) : undefined,
          inspect() {
            node.scripts = window.reviewDOMScripts?.(el);
            const local =
              edits.get(el)?.current ||
              (transform === 'none'
                ? { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
                : readTransform(el).value);
            Object.assign(node, local);
          },
        })
      )
        return true;
    }
    return partial;
  }

  function domNodes() {
    domIndex.clear();
    canvas.reset();
    if (!document.body) return [];
    const nodes = [],
      seen = new WeakMap(),
      visibilityCache = new WeakMap();
    const world = worldObjects();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (el) =>
        hiddenTags.has(el.tagName.toUpperCase()) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    for (let el = document.body; el && nodes.length < maxNodes; el = walker.nextNode()) {
      const parent = seen.get(el.parentElement);
      const index = (parent?.counts.get(el.localName) || 0) + 1;
      parent?.counts.set(el.localName, index);
      const name = label(el),
        id = idFor(el);
      const path = clip((parent ? parent.path + '/' : '') + segment(el, index), 1024);
      seen.set(el, { id, path, counts: new Map() });
      nodes.push({
        id,
        parentId: parent?.id || null,
        name,
        path,
        components: componentNames(el),
        scripts: window.reviewDOMScripts(el),
        kind: 'dom',
        ...visibilityFields(domVisibility(el, visibilityCache)),
      });
      if (world?.canvas === el) world.append(nodes.at(-1), nodes, maxNodes);
      else if (el.tagName === 'CANVAS') canvas.append(el, nodes.at(-1), nodes, maxNodes);
    }
    return nodes;
  }

  function inspectDom(id) {
    const el = domIndex.get(id);
    if (!el) return worldObjects()?.inspect?.(id) || canvas.inspect(id);
    if (!el?.isConnected) return null;
    const rect = el.getBoundingClientRect(),
      value = edits.get(el)?.current || readTransform(el).value;
    return {
      id,
      name: label(el),
      path: domPath(el),
      layoutSelector: layoutSelector(el),
      components: componentNames(el),
      scripts: window.reviewDOMScripts(el),
      ...value,
      ...visibilityFields(domVisibility(el)),
      materialTarget: el.tagName === 'CANVAS',
      hasCanvasLayers: el.tagName === 'CANVAS' && !!window.reviewSandLayers,
      kind: 'dom',
      gizmo: domGizmo(el, rect, value),
      bounds: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    };
  }

  function preview(id) {
    const el = domIndex.get(id);
    if (!el) return inspectDom(id);
    if (!el.isConnected || !domVisibility(el).visible) return null;
    const rect = el.getBoundingClientRect();
    return { name: label(el), bounds: { x: rect.x, y: rect.y, w: rect.width, h: rect.height } };
  }

  function visibilityReader() {
    const cache = new WeakMap();
    return (id) => {
      const el = domIndex.get(id);
      return el?.isConnected ? visibilityFields(domVisibility(el, cache)) : canvas.visibility(id, cache);
    };
  }

  function pick(x, y) {
    let el = document.elementFromPoint(x, y);
    const world = worldObjects();
    if (world && world.canvas === el) {
      const id = world.pick(x, y);
      if (id !== undefined) return id;
    }
    if (window.reviewSandLayers) el = window.reviewSandLayers.pick(el, x, y);
    else if (el?.tagName === 'CANVAS') return canvas.pick(el, x, y) ?? idFor(el);
    if (el && document.body?.contains(el)) return idFor(el);
  }

  function pickAll(x, y, cycle = false) {
    const cache = new WeakMap(),
      parents = new Set(),
      hits = new Set(),
      world = worldObjects();
    // The browser accounts for transforms, clipping and CSS stacking contexts.
    // For a direct bottom pick, skip wrappers even if a negative z-index child
    // was painted behind its parent. Alt can still cycle through those parents.
    const elements = document.elementsFromPoint(x, y).filter((el) => {
      if (el === document.body || !document.body?.contains(el) || !domVisibility(el, cache).visible)
        return false;
      if (!cycle) {
        for (let p = el.parentElement; p && !parents.has(p); p = p.parentElement) parents.add(p);
      }
      return true;
    });
    for (const el of elements) {
      if (parents.has(el)) continue;
      if (world?.canvas === el) {
        if (world.pickAll) {
          for (const id of world.pickAll(x, y)) hits.add(id);
          continue;
        }
        const id = world.pick(x, y);
        if (id != null) hits.add(id);
        if (id !== undefined) continue;
      }
      if (window.reviewSandLayers) {
        const target = window.reviewSandLayers.pick(el, x, y);
        if (target && document.body.contains(target)) hits.add(idFor(target));
      } else if (el.tagName === 'CANVAS') {
        const draws = canvas.pickAll(el, x, y);
        for (const id of draws) hits.add(id);
        if (!draws.length) hits.add(idFor(el));
      } else hits.add(idFor(el));
    }
    return [...hits];
  }

  function transform(id, changes, batch) {
    const el = domIndex.get(id);
    transformDom(el, changes);
    window.reviewSandLayers?.changed(el, batch);
  }

  function setVisible(id, value) {
    const el = domIndex.get(id);
    if (!el) throw Error('画布绘制项仅支持选取和批注');
    setDomVisible(el, value);
    window.reviewSandLayers?.changed(el, false);
  }

  function observe(onChange) {
    canvas.observe(onChange);
    const observer = new MutationObserver((records) => {
      const relevant = (el) => el.nodeType === 1 && !hiddenTags.has(el.tagName.toUpperCase());
      if (
        records.some(
          (r) =>
            r.type === 'attributes' ||
            Array.prototype.some.call(r.addedNodes, relevant) ||
            Array.prototype.some.call(r.removedNodes, relevant),
        )
      )
        onChange();
    });
    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributeFilter: ['data-review-name', 'data-node-name'],
      });
    }
    return () => {
      canvas.observe(null);
      observer.disconnect();
    };
  }

  return {
    nodes: domNodes,
    frameNodes,
    useWorldObjects(read) {
      worldObjects = read;
    },
    pause: canvas.pause,
    get canvasLayers() {
      return !!window.reviewSandLayers || canvas.active;
    },
    inspect: inspectDom,
    preview,
    visibilityReader,
    pick,
    pickAll,
    transform,
    setVisible,
    redraw: () => window.reviewSandLayers?.redraw?.(),
    elementFor: (id) => domIndex.get(id),
    idFor,
    observe,
  };
}
