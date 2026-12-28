// A timer or score written to a container's dataset may change every tick.
// Only rescan descendants if a selector can actually change its match. Treat
// escaped, non-literal or unreadable rules conservatively.
function selectorDependencies() {
  const data = new Map();
  const related = new Map();
  let count = 0;
  function scan(rules) {
    for (const rule of rules) {
      if (++count > 4096 || rule.styleSheet) throw Error();
      const selector = rule.selectorText;
      if (selector) {
        if (selector.includes('\\')) throw Error();
        // Changes can also affect an ancestor, a sibling, or a descendant
        // of the currently hovered control. Compare native selector matches
        // instead of recapturing every sibling on each insertion or removal.
        if (
          /:(?:first-|last-|only-|nth-|empty|has\(|hover|focus|active|checked|disabled)|[~+]/.test(selector)
        ) {
          if (related.size >= 64 || selector.length > 1024) throw Error();
          related.set(selector.replace(/::?(?:before|after)\b/gi, ''), new Set());
        }
        for (const [attr, key, value] of selector.matchAll(/\[(data-[\w-]+)(?:="([^"]*)")?[^\]]*\]/gi)) {
          const name = key.toLowerCase();
          if (value === undefined || attr !== '[' + key + '="' + value + '"]') data.set(name, true);
          else if (data.get(name) !== true) {
            if (!data.has(name)) data.set(name, new Set());
            data.get(name).add(value);
          }
        }
      }
      if (rule.cssRules) scan(rule.cssRules);
    }
  }
  try {
    for (const sheet of [...document.styleSheets, ...(document.adoptedStyleSheets || [])])
      scan(sheet.cssRules);
    return { data, related };
  } catch {
    return {};
  }
}

// Only used for large DOM scenes. Prepare immutable presentation properties
// over several game ticks. The actual sample still takes its text, draw buffers,
// image sources, bounds and hit index together, on a single tick.
export function createStyleCache(read, now) {
  let rows = new WeakMap();
  const dirty = new Set();
  const queue = new Set();
  let width,
    height,
    rules,
    preparingSince,
    animated = new Set();
  function reset() {
    rows = new WeakMap();
    dirty.clear();
    queue.clear();
    dirty.add(document.body);
    rules = null;
    width = innerWidth;
    height = innerHeight;
  }
  function changed(records) {
    for (const record of records) {
      const el = record.type === 'characterData' ? record.target.parentElement : record.target;
      if (!el || !el.isConnected) continue;
      if (record.type === 'attributes') {
        const name = record.attributeName;
        const value = el.getAttribute(name);
        if (record.oldValue === value) continue;
        if (rules?.data && name.startsWith('data-')) {
          const used = rules.data.get(name);
          if (used !== true && !used?.has(record.oldValue) && !used?.has(value)) continue;
        }
      }
      if (el === document.documentElement || el.localName === 'style' || document.head?.contains(el)) {
        reset();
        return;
      }
      // Inherited properties, CSS variables and structural selectors can
      // change the entire subtree, including its generated decorations.
      if (dirty.size >= 1024) {
        reset();
        return;
      }
      if (record.type === 'childList' && rules?.related) {
        enqueue(el);
        for (const child of record.addedNodes) if (child.nodeType === 1) dirty.add(child);
        continue;
      }
      dirty.add(rules?.related ? el : document.body);
    }
  }
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    childList: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
    subtree: true,
  });
  document.fonts?.addEventListener('loadingdone', reset);
  reset();

  function enqueue(el) {
    if (!el || !el.isConnected) return;
    rows.delete(el);
    // Bound prefetch to the same maximum as the presentation tree.
    if (queue.size < 1024) queue.add(el);
  }
  function prepare() {
    const deadline = now() + 5;
    changed(observer.takeRecords());
    if (innerWidth !== width || innerHeight !== height) reset();
    rules ||= selectorDependencies();
    preparingSince ??= now();
    for (const [selector, old] of rules.related || []) {
      const current = new Set(document.querySelectorAll(selector));
      for (const el of current) if (!old.has(el)) dirty.add(el);
      for (const el of old) if (!current.has(el)) dirty.add(el);
      rules.related.set(selector, current);
    }
    for (const el of dirty) {
      if (!el.isConnected) continue;
      let parent = el.parentElement;
      while (parent && !dirty.has(parent)) parent = parent.parentElement;
      if (parent) continue;
      enqueue(el);
      const children = el.getElementsByTagName('*');
      for (let i = 0; i < 1024 && children.item(i); i++) enqueue(children[i]);
    }
    dirty.clear();
    for (const el of queue) {
      queue.delete(el);
      if (
        el.isConnected &&
        el.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        !el.matches('script,style,link,template,meta,title,head,noscript,audio,source,base')
      ) {
        const css = getComputedStyle(el);
        if (css.display !== 'none') {
          try {
            rows.set(el, read(el, css));
          } catch {
            // The real pass will reject unsupported visible styles. Do not
            // reject a scene because of a descendant of a hidden container.
          }
        }
      }
      // Continuously replaced UI must still produce recording points.
      if (queue.size && now() >= deadline && now() - preparingSince < 1500) return false;
    }
    preparingSince = null;
    // CSS and Web Animations can change without any attribute mutation.
    // Re-read both running targets and their final styles when they finish.
    for (const el of animated) rows.delete(el);
    animated = new Set(
      document
        .getAnimations()
        .map((a) => a.effect?.target)
        .filter(Boolean),
    );
    for (const el of animated) rows.delete(el);
    return true;
  }
  return {
    prepare,
    get: (el) => rows.get(el),
    disconnect() {
      observer.disconnect();
      document.fonts?.removeEventListener('loadingdone', reset);
    },
  };
}
