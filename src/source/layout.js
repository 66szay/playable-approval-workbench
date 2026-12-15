import { prologue } from './prologue.js';
import { createDOMLayout } from './dom-layout.js';
// Installed before the game's own scripts. Native bridges can read the
// overrides at construction time and set layoutApplied=true. Older adapters
// are replayed once as soon as their nodes become available.
function installLayout(layout, dom) {
  window.__PC_LAYOUT__ = layout;
  const pending = new Map(Object.entries(layout.nodes));
  function mountScene() {
    const scene = window.playableReviewScene;
    if (scene?.layoutApplied === true) {
      pending.clear();
      return;
    }
    if (typeof scene?.inspect !== 'function' || typeof scene.transform !== 'function') return;
    let changed = false;
    for (const [id, patch] of pending) {
      if (!scene.inspect(id)) continue;
      const { localVisible, ...vectors } = patch;
      if (Object.keys(vectors).length) scene.transform(id, vectors, true);
      if (typeof localVisible === 'boolean') scene.setVisible?.(id, localVisible);
      pending.delete(id);
      changed = true;
    }
    if (changed) scene.redraw?.();
  }
  function mountDOM() {
    const rows = Object.entries(layout.dom).map(([selector, patch]) => ({
      selector,
      patch,
      seen: new WeakSet(),
    }));
    function apply() {
      for (const { selector, patch, seen } of rows) {
        const el = document.querySelector(selector);
        if (!el || seen.has(el)) continue;
        seen.add(el);
        if (dom.groups.some((key) => patch[key])) dom.transformDom(el, patch);
        if (typeof patch.localVisible === 'boolean') dom.setDomVisible(el, patch.localVisible);
      }
    }
    apply();
    // Watch only additions, never score text or per-frame style changes.
    new MutationObserver((records) => {
      if (records.some((r) => Array.prototype.some.call(r.addedNodes, (n) => n.nodeType === 1))) apply();
    }).observe(document.body, { childList: true, subtree: true });
  }
  document.addEventListener(
    'DOMContentLoaded',
    () => {
      if (dom && document.body) mountDOM();
      if (!pending.size) return;
      let tries = 0;
      function retry() {
        mountScene();
        if (pending.size && ++tries < 35) setTimeout(retry, Math.min(1000, tries * 80));
      }
      retry();
      if (pending.size) window.addEventListener('playable-review-scene-ready', mountScene);
    },
    { once: true },
  );
}

export function withLayout(html, edits) {
  if (!edits?.size) return html;
  const tags =
    /<script id="review-layout-values" type="application\/json">([^<]*)<\/script><script id="review-layout-loader">[\s\S]*?<\/script>/;
  const match = html.match(tags),
    previous = match && JSON.parse(match[1]);
  const nodes = new Map(Object.entries(previous?.nodes || {})),
    dom = new Map(Object.entries(previous?.dom || {}));
  for (const { adapter, record } of edits.values()) {
    const targetMap = adapter === 'custom' ? nodes : dom;
    for (const { target, before, after } of record.changes || [record]) {
      const id = adapter === 'custom' ? target.id : target.layoutSelector;
      if (!id) continue;
      const patch = { ...targetMap.get(id) };
      if (record.kind === 'visibility') patch.localVisible = after.localVisible;
      else
        for (const key of ['position', 'rotation', 'scale']) {
          if (after[key].some((value, i) => value !== before[key][i])) patch[key] = after[key];
        }
      if (Object.keys(patch).length) targetMap.set(id, patch);
    }
  }
  if (!nodes.size && !dom.size) return html;
  const data = JSON.stringify({
    version: 1,
    nodes: Object.fromEntries(nodes),
    dom: Object.fromEntries(dom),
  }).replace(/</g, '\\u003c');
  const helper = dom.size ? 'window.__reviewDOMLayout || (' + createDOMLayout.toString() + ')()' : 'null';
  const code =
    '(' +
    installLayout.toString() +
    ')(JSON.parse(document.getElementById("review-layout-values").textContent),' +
    helper +
    ');';
  const pair =
    '<script id="review-layout-values" type="application/json">' +
    data +
    '</' +
    'script>' +
    '<script id="review-layout-loader">' +
    code.replace(/<\/script/gi, '<\\/script') +
    '</' +
    'script>';
  if (match) return html.replace(tags, () => pair);
  return html.replace(prologue, (prefix) => prefix + pair);
}
