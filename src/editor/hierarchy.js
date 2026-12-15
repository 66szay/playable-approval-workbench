import { $, element } from '../ui/dom.js';
import { reviewHierarchyIcons } from './icons.js';

export function createHierarchy({
  state,
  objectRef,
  toast,
  bridge,
  drafts,
  records,
  annotations,
  controls,
  showInspection,
  applySelection,
  selectObject,
}) {
  const { review, player, scene, editing } = state;
  const { request, post } = bridge;
  const { saveNow } = drafts;
  const { addRecord } = records;
  const { exitBrush } = annotations;
  const { syncControls } = controls;
  function indexTree(list) {
    const first = !scene.nodeList.length;
    scene.nodeList = list.filter((node) => node && node.id != null);
    scene.nodeIndex = new Map(scene.nodeList.map((n) => [n.id, n]));
    scene.children = new Map();
    for (const node of scene.nodeList) {
      const key = node.parentId !== node.id && scene.nodeIndex.has(node.parentId) ? node.parentId : null;
      if (!scene.children.has(key)) scene.children.set(key, []);
      scene.children.get(key).push(node);
    }
    if (first)
      for (const root of scene.children.get(null) || []) {
        scene.expanded.add(root.id);
        for (const child of scene.children.get(root.id) || []) scene.expanded.add(child.id);
      }
    if ([...scene.selectedIds].some((id) => !scene.nodeIndex.has(id))) {
      applySelection([...scene.selectedIds].filter((id) => scene.nodeIndex.has(id)));
      return;
    }
    renderTree();
  }
  function expandAncestors(id) {
    const seen = new Set();
    for (
      let n = scene.nodeIndex.get(id);
      n && scene.nodeIndex.has(n.parentId) && !seen.has(n.id);
      n = scene.nodeIndex.get(n.parentId)
    ) {
      seen.add(n.id);
      scene.expanded.add(n.parentId);
    }
  }
  const visibleTreeRows = new Set(),
    eyeButtons = new Map();
  let treeObserver;
  function refreshVisibleRows() {
    if (!player.ready || !player.iframe || document.hidden) return;
    const ids = new Set(scene.selectedIds);
    for (const id of visibleTreeRows) {
      if (ids.size >= 256) break;
      ids.add(id);
    }
    if (ids.size) post('visibilityState', { ids: [...ids] });
  }
  function paintEye(button, node) {
    const local = node.localVisible !== false,
      inherited = node.hiddenByParent === true,
      supported =
        player.capabilities.visibility === true && !['canvas-draw', 'webgl-draw'].includes(node.kind);
    const state = inherited ? '父级隐藏' : local ? '显示' : '隐藏';
    button.disabled = !supported;
    button.setAttribute('aria-pressed', String(local));
    button.setAttribute('aria-label', (local ? '隐藏 ' : '显示 ') + node.name + '，当前' + state);
    button.title = supported ? (local ? '隐藏' : '显示') + '此对象 · ' + state : '此对象未提供显隐接口';
    button.dataset.visibility = inherited && local ? 'inherited' : local ? 'shown' : 'hidden';
    button.parentElement?.classList.toggle('tree-object-hidden', node.visible === false);
    button.querySelector('.visibility-origin').textContent = inherited ? '父隐' : '';
  }
  function applyVisibilityState(rows) {
    let selectionChanged = false;
    for (const value of rows) {
      const node = scene.nodeIndex.get(value.id);
      if (
        !node ||
        (node.localVisible === value.localVisible &&
          node.visible === value.visible &&
          node.hiddenByParent === value.hiddenByParent)
      )
        continue;
      Object.assign(node, value);
      const button = eyeButtons.get(node.id);
      if (button) paintEye(button, node);
      if (scene.selectedIds.has(node.id)) selectionChanged = true;
    }
    if (selectionChanged) post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
  }
  function visibilityLabel(state) {
    return (
      (state.localVisible ? '自身开启' : '自身关闭') +
      ' / ' +
      (state.visible ? '画面显示' : state.hiddenByParent ? '父级隐藏' : '画面隐藏')
    );
  }
  async function editVisibility(id, undoRecord = null) {
    if (!review.active || editing.busy || !player.capabilities.visibility) return;
    exitBrush();
    const token = player.epoch;
    editing.busy = true;
    syncControls();
    try {
      const response = await request(
        'visibility',
        undoRecord ? { id, visible: undoRecord.before.localVisible } : { id },
      );
      if (player.epoch !== token) return;
      const { node, before, after, metrics: snapshot } = response;
      const record = addRecord(undoRecord ? 'undo' : 'visibility', {
        target: objectRef(node),
        before,
        after,
        frame: snapshot.frame,
        elapsedMs: snapshot.elapsedMs,
        metrics: snapshot,
        paused: response.paused,
        text: visibilityLabel(before) + ' → ' + visibilityLabel(after),
        ...(undoRecord ? { undoOf: undoRecord.id } : {}),
      });
      if (undoRecord) editing.undoStack.pop();
      else editing.undoStack.push(record);
      applyVisibilityState([{ id, ...after }]);
      refreshVisibleRows();
      if (scene.selectedId === id) showInspection(node);
      saveNow();
    } catch (err) {
      if (player.epoch === token) toast(err.message);
    } finally {
      if (player.epoch === token) {
        editing.busy = false;
        syncControls();
      }
    }
  }
  function renderTree() {
    const container = $('tree-list'),
      query = $('tree-search').value.trim().toLowerCase(),
      fragment = document.createDocumentFragment();
    visibleTreeRows.clear();
    eyeButtons.clear();
    treeObserver?.disconnect();
    treeObserver ||= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.dataset.nodeId;
          if (eyeButtons.get(id) !== entry.target) continue;
          if (entry.isIntersecting) visibleTreeRows.add(id);
          else visibleTreeRows.delete(id);
        }
        refreshVisibleRows();
      },
      { root: container },
    );
    const matches = query
      ? scene.nodeList.filter((n) =>
          [n.name, n.path, ...(n.components || [])].some((v) =>
            String(v ?? '')
              .toLowerCase()
              .includes(query),
          ),
        )
      : null;
    $('node-count').textContent =
      (matches ? matches.length + ' / ' : '') +
      scene.nodeList.length +
      ' 个对象' +
      (scene.selectedIds.size ? ' · 已选 ' + scene.selectedIds.size : '');
    scene.treeOrder = [];
    function add(node, depth) {
      scene.treeOrder.push(node.id);
      const row = element('div', 'tree-row' + (scene.selectedIds.has(node.id) ? ' selected' : ''));
      if (node.id === scene.selectedId) row.classList.add('primary-selection');
      row.style.paddingLeft = Math.min(depth, 12) * 11 + 'px';
      if (scene.children.has(node.id) && !query) {
        const expander = element('button', 'tree-expander', scene.expanded.has(node.id) ? '▾' : '▸');
        expander.type = 'button';
        expander.setAttribute('aria-label', (scene.expanded.has(node.id) ? '折叠 ' : '展开 ') + node.name);
        expander.addEventListener('click', () => {
          if (!scene.expanded.delete(node.id)) scene.expanded.add(node.id);
          renderTree();
        });
        row.append(expander);
      } else row.append(element('span', 'tree-spacer'));
      const item = element('button', 'tree-item');
      item.type = 'button';
      item.dataset.nodeId = String(node.id);
      item.title = node.path || node.name;
      item.setAttribute('aria-pressed', String(scene.selectedIds.has(node.id)));
      item.append(
        reviewHierarchyIcons.render(node, review.active?.adapter),
        element('span', '', node.name || '(未命名)'),
      );
      item.addEventListener('click', (e) => selectObject(node.id, e, true));
      row.append(item);
      const eye = element('button', 'tree-visibility');
      eye.type = 'button';
      eye.dataset.nodeId = String(node.id);
      const icon = element('span', 'visibility-icon');
      icon.setAttribute('aria-hidden', 'true');
      eye.append(element('span', 'visibility-origin'), icon);
      row.append(eye);
      paintEye(eye, node);
      eyeButtons.set(node.id, eye);
      treeObserver.observe(eye);
      eye.addEventListener('click', () => editVisibility(node.id));
      fragment.append(row);
    }
    if (matches) for (const node of matches) add(node, 0);
    else {
      const stack = (scene.children.get(null) || [])
          .slice()
          .reverse()
          .map((n) => [n, 0]),
        visited = new Set();
      while (stack.length) {
        const [node, depth] = stack.pop();
        if (visited.has(node.id)) continue;
        visited.add(node.id);
        add(node, depth);
        if (scene.expanded.has(node.id))
          for (const child of (scene.children.get(node.id) || []).slice().reverse())
            stack.push([child, depth + 1]);
      }
    }
    if (!fragment.childNodes.length)
      fragment.append(
        element(
          'p',
          'void',
          query ? '没有匹配的对象' : player.ready ? '暂无可检查的对象' : '正在等待试玩对象…',
        ),
      );
    container.replaceChildren(fragment);
  }

  return { indexTree, expandAncestors, renderTree, refreshVisibleRows, applyVisibilityState, editVisibility };
}
