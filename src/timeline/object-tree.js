import { $ } from '../ui/dom.js';
import { createObjectModel } from '../host/state.js';
import { revealSelection, selectionFor } from '../editor/inspector.js';
import { sanitizeFrameNode } from '../runtime/full/frame-index.js';

// Keep the saved live model (including its search, selection, expansion and
// range anchor) separate. The same hierarchy renderer handles either model.
export function createHistoryTree({ hierarchy, read, freeze, toast, selected }) {
  let model,
    frame,
    local,
    loaded,
    revision = 0,
    request = 0,
    scheduled,
    pending;
  const list = $('tree-list');
  // Freeze before pointerup. Playback must not change which row is under the pointer.
  $('hierarchy-panel').addEventListener(
    'pointerdown',
    () => {
      if (frame) freeze();
    },
    true,
  );
  function setLoaded(value) {
    loaded = value;
    list.setAttribute('aria-busy', String(!value));
  }
  function reset(next) {
    cancelAnimationFrame(scheduled);
    revision++;
    request++;
    pending = null;
    frame = next;
    local = false;
    if (!next) {
      setLoaded(true);
      model = null;
      hierarchy.displayHistory(null);
      return;
    }
    setLoaded(false);
    if (model) {
      // Keep stable rows mounted across state changes. Until the incoming
      // list is validated, none of the old rows may be used for inspection.
      model.rangeAnchor = null;
      if (model.visibility?.size) {
        model.visibility.clear();
        hierarchy.renderTree();
      }
      if (model.selectedIds.size) publish([], true);
      return;
    }
    model = createObjectModel();
    model.visibility = new Map();
    model.emptyLabel = '正在读取历史层级…';
    hierarchy.displayHistory(model);
    hierarchy.renderTree();
  }
  function fill(rows) {
    setLoaded(true);
    model.emptyLabel = '此时间点没有可用的对象层级';
    const seen = new Set();
    const nodes = [];
    for (const item of rows || []) {
      if (item?.id == null || seen.has(item.id)) continue;
      nodes.push(item);
      seen.add(item.id);
    }
    for (const item of model.inspected.values()) if (!seen.has(item.id)) nodes.push(item);
    if (pending) {
      const queued = pending;
      pending = null;
      queueMicrotask(() => {
        if (request === queued.token) select(...queued.args);
      });
    }
    // A moving object changes bounds and transforms, not its hierarchy. Use
    // the fresh data for picking without rebuilding identical DOM controls.
    if (
      nodes.length &&
      nodes.length === model.nodeList.length &&
      nodes.every((node, i) => {
        const old = model.nodeList[i];
        return (
          node.id === old.id &&
          node.parentId === old.parentId &&
          node.name === old.name &&
          node.path === old.path &&
          node.kind === old.kind &&
          node.visible === old.visible &&
          node.localVisible === old.localVisible &&
          node.hiddenByParent === old.hiddenByParent &&
          String(node.components) === String(old.components) &&
          String(node.scripts) === String(old.scripts)
        );
      })
    ) {
      model.nodeList = nodes;
      model.nodeIndex = new Map(nodes.map((node) => [node.id, node]));
      hierarchy.refreshHistoryEyes();
      return;
    }
    hierarchy.indexTree(nodes, model);
    if (model.selectedId != null) {
      hierarchy.expandAncestors(model.selectedId, model);
      hierarchy.renderSelection(model);
    }
  }
  function load(index) {
    if (!model) return;
    cancelAnimationFrame(scheduled);
    const ticket = ++revision;
    local = !!index;
    if (index) {
      fill(index.nodes.slice().sort((a, b) => (a.treeOrder ?? 0) - (b.treeOrder ?? 0)));
      return;
    }
    // The viewport paints first. Skip requests for points scrubbed through
    // within a single display refresh.
    scheduled = requestAnimationFrame(async () => {
      try {
        const list = await read('tree');
        if (ticket !== revision) return;
        fill(
          list
            ?.slice(0, 10000)
            .map((n) => sanitizeFrameNode(n))
            .filter(Boolean),
        );
      } catch {
        if (ticket !== revision) return;
        setLoaded(true);
        model.emptyLabel = '暂时无法读取历史层级，可点刷新重试';
        hierarchy.indexTree([], model);
      }
    });
  }
  function publish(nodes, fromTree) {
    if (!model) return;
    request++;
    model.inspected = new Map(nodes.map((n) => [n.id, n]));
    model.selectedIds = new Set(model.inspected.keys());
    model.selectedId = nodes.at(-1)?.id ?? null;
    model.selected = nodes.at(-1) || null;
    if (!model.selected) model.rangeAnchor = null;
    else {
      if (!fromTree) {
        model.rangeAnchor = model.selectedId;
        const query = $('tree-search').value.trim();
        if (query && !model.treeOrder.includes(model.selectedId)) $('tree-search').value = '';
      }
      if (loaded && !model.nodeIndex.has(model.selectedId)) fill(model.nodeList);
      hierarchy.expandAncestors(model.selectedId, model);
    }
    hierarchy.renderSelection(model);
    if (!fromTree && model.selected) revealSelection();
  }
  async function select(id, event, after) {
    if (!model || !model.nodeIndex.has(id)) return;
    freeze();
    if (!loaded) {
      pending = { token: ++request, args: [id, event, after] };
      return;
    }
    const token = ++request,
      current = frame;
    const ids = after ? [id] : selectionFor(model, id, event, true);
    if (!ids) return;
    if (ids.length > 32) return toast('最多同时选择 32 个对象');
    try {
      let details;
      if (local) details = ids.map((i) => model.nodeIndex.get(i));
      else if (ids.length) details = await read('inspect', ids);
      if (current !== frame || token !== request) return;
      const map = new Map((details || []).map((n) => [n.id, n]));
      const nodes = ids.map((i) => {
        const meta = model.nodeIndex.get(i);
        const safe = sanitizeFrameNode(map.get(i) || meta, meta);
        return {
          ...safe,
          history: { source: 'hierarchy', recordedFrame: frame.serial, generation: frame.generation },
        };
      });
      if (after) after(nodes.at(-1));
      else selected(nodes);
    } catch (e) {
      if (current === frame && token === request) toast('无法读取该历史对象 · ' + e.message);
    }
  }
  return {
    reset,
    load,
    publish,
    select,
    cancelSelection() {
      pending = null;
      request++;
    },
    unavailable: () => fill([]),
    get model() {
      return model;
    },
  };
}
