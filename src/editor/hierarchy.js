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
  let historical = null,
    savedView;
  function displayHistory(model) {
    if (historical === model) return;
    if (!historical && model) {
      savedView = { query: $('tree-search').value, top: $('tree-list').scrollTop };
      $('tree-search').value = '';
    }
    historical = model;
    $('tree-heading').textContent = model ? '对象层级 · 历史' : '对象层级';
    if (!model && savedView) {
      $('tree-search').value = savedView.query;
      renderTree();
      $('tree-list').scrollTop = savedView.top;
      savedView = null;
    }
  }
  function indexTree(list, scene = state.scene) {
    if (displayed === scene) displayed = null;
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
    if (scene === historical) return renderTree();
    if ([...scene.selectedIds].some((id) => !scene.nodeIndex.has(id))) {
      applySelection([...scene.selectedIds].filter((id) => scene.nodeIndex.has(id)));
      return;
    }
    if (!historical) renderTree();
  }
  function expandAncestors(id, scene = state.scene) {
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
  const buttons = new Map();
  let displayed, displayedQuery;
  const visibleTreeRows = new Set(),
    eyeButtons = new Map();
  let treeObserver;
  function refreshVisibleRows() {
    if (historical || !player.ready || !player.iframe || document.hidden) return;
    const ids = new Set(scene.selectedIds);
    for (const id of visibleTreeRows) {
      if (ids.size >= 256) break;
      ids.add(id);
    }
    if (ids.size) post('visibilityState', { ids: [...ids] });
  }
  function parentHidden(node, edits) {
    if (!historical?.visibility?.size || edits?.comparing) return !!node.hiddenByParent;
    const seen = new Set();
    let parent = historical.nodeIndex.get(node.parentId);
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (!(historical.visibility.get(parent.id) ?? parent.localVisible !== false)) return true;
      parent = historical.nodeIndex.get(parent.parentId);
    }
    return false;
  }
  function paintEye(button, node) {
    const edits = historical && state.tools.timeline?.inspection?.edits;
    const suggestion = !edits?.comparing ? historical?.visibility?.get(node.id) : undefined;
    const preview = edits?.supported(node.id);
    const local = suggestion ?? node.localVisible !== false,
      inherited = parentHidden(node, edits),
      supported =
        !edits?.comparing &&
        (preview ||
          ((historical || player.capabilities.visibility === true) &&
            !node.liveControl &&
            node.kind !== 'canvas-draw' &&
            (node.kind !== 'webgl-draw' || (historical && node.components?.includes('Three.js')))));
    const label =
      suggestion != null
        ? local
          ? '建议显示'
          : '建议隐藏'
        : inherited
          ? '父级隐藏'
          : local
            ? '显示'
            : '隐藏';
    button.disabled = !supported;
    button.setAttribute('aria-pressed', String(local));
    button.setAttribute('aria-label', (local ? '隐藏 ' : '显示 ') + node.name + '，当前' + label);
    button.title = supported
      ? (preview ? '单帧预览并批注 · ' : historical ? '记录历史显隐批注 · ' : '') +
        (local ? '隐藏' : '显示') +
        '此对象 · ' +
        label
      : edits?.comparing
        ? '切回修改后可编辑'
        : '此对象未提供显隐接口';
    button.dataset.visibility = inherited && local ? 'inherited' : local ? 'shown' : 'hidden';
    button.parentElement?.classList.toggle(
      'tree-object-hidden',
      inherited || !local || (node.visible === false && !node.hiddenByParent && suggestion == null),
    );
    button.querySelector('.visibility-origin').textContent =
      suggestion != null ? '批注' : inherited ? '父隐' : '';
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
      if (!historical && button) paintEye(button, node);
      if (scene.selectedIds.has(node.id)) selectionChanged = true;
    }
    if (!historical && selectionChanged)
      post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
  }
  function visibilityLabel(state) {
    return (
      (state.localVisible ? '自身开启' : '自身关闭') +
      ' / ' +
      (state.visible ? '画面显示' : state.hiddenByParent ? '父级隐藏' : '画面隐藏')
    );
  }
  async function editVisibility(id, undoRecord = null) {
    if (historical) return state.tools.timeline.inspection.visibility(id);
    if (scene.nodeIndex.get(id)?.liveControl) return;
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
  function renderCount(scene, query, count) {
    $('node-count').textContent =
      (query ? count + ' / ' : '') +
      scene.nodeList.length +
      ' 个对象' +
      (scene.selectedIds.size ? ' · 已选 ' + scene.selectedIds.size : '');
  }
  function renderSelection(scene) {
    if (scene !== (historical || state.scene)) return;
    const query = $('tree-search').value.trim().toLowerCase();
    if (
      scene !== displayed ||
      query !== displayedQuery ||
      (!query && scene.selectedId != null && !buttons.has(scene.selectedId))
    )
      return renderTree();
    // Keep keyboard focus and scroll position when just the selection changes.
    for (const [id, button] of buttons) {
      const selected = scene.selectedIds.has(id);
      const row = button.parentElement;
      if (!selected && !row.classList.contains('selected')) continue;
      button.setAttribute('aria-pressed', String(selected));
      row.classList.toggle('selected', selected);
      row.classList.toggle('primary-selection', id === scene.selectedId);
    }
    renderCount(scene, query, buttons.size);
  }
  function renderTree() {
    const scene = historical || state.scene;
    const container = $('tree-list'),
      query = $('tree-search').value.trim().toLowerCase(),
      fragment = document.createDocumentFragment();
    visibleTreeRows.clear();
    buttons.clear();
    displayed = scene;
    displayedQuery = query;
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
    renderCount(scene, query, matches?.length);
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
      buttons.set(node.id, item);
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
      if (!historical) treeObserver.observe(eye);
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
          query
            ? '没有匹配的对象'
            : historical
              ? historical.emptyLabel || '该时间点没有可用的对象层级'
              : player.ready
                ? '暂无可检查的对象'
                : '正在等待试玩对象…',
        ),
      );
    container.replaceChildren(fragment);
  }

  return {
    displayHistory,
    refreshHistoryEyes() {
      if (!historical) return;
      for (const [id, button] of eyeButtons) {
        const node = historical.nodeIndex.get(id);
        if (node) paintEye(button, node);
      }
    },
    indexTree,
    expandAncestors,
    renderTree,
    renderSelection,
    refreshVisibleRows,
    applyVisibilityState,
    editVisibility,
  };
}
