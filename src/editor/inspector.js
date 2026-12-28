import { $, element } from '../ui/dom.js';
import { finite } from '../host/values.js';
import { fields, axes } from './vectors.js';

// Shared semantics for viewport picks and hierarchical range selection.
export function selectionFor(scene, id, event = null, fromTree = false) {
  const additive = !!event && (event.ctrlKey || event.metaKey || scene.multiSelect);
  if (id == null) {
    return additive || event?.shiftKey ? null : [];
  }
  const ids = new Set(additive || (!fromTree && event?.shiftKey) ? scene.selectedIds : []);
  const anchorIndex = scene.treeOrder.indexOf(scene.rangeAnchor),
    index = scene.treeOrder.indexOf(id);
  if (fromTree && event?.shiftKey && anchorIndex >= 0 && index >= 0) {
    for (const member of scene.treeOrder.slice(
      Math.min(anchorIndex, index),
      Math.max(anchorIndex, index) + 1,
    ))
      ids.add(member);
    ids.delete(id);
    ids.add(id);
  } else {
    if (!additive || !ids.delete(id)) ids.add(id);
    scene.rangeAnchor = id;
  }
  return [...ids];
}

export function revealSelection() {
  const tree = $('tree-list'),
    row = tree.querySelector('.primary-selection');
  if (!row) return;
  const item = row.getBoundingClientRect(),
    panel = tree.getBoundingClientRect();
  if (item.top < panel.top || item.bottom > panel.bottom)
    tree.scrollTop += item.top - panel.top - (panel.height - item.height) / 2;
}

export function createInspector({ state, bridge, canTransformSelection, controls, hierarchy }) {
  const { review, player, scene, editing, tools } = state;
  const { post } = bridge;
  const { syncControls } = controls;
  const { expandAncestors, renderSelection } = hierarchy;
  const frame = $('frame-wrap'),
    box = $('selection-box'),
    peers = [];
  function positionLabel(bounds) {
    const label = $('selection-label');
    // The game and selection rectangles use logical pixels. Keep titles and
    // stroke weights legible even when a high-resolution preview is fitted.
    const displayWidth = frame.getBoundingClientRect().width;
    if (!displayWidth) return;
    const unit = frame.clientWidth / displayWidth;
    frame.style.setProperty('--selection-unit', unit + 'px');
    label.style.maxWidth = Math.min(200 * unit, frame.clientWidth) + 'px';
    const w = label.offsetWidth,
      h = label.offsetHeight;
    const x = Math.min(Math.max(bounds.x, 0), frame.clientWidth - w);
    const gap = box.dataset.kind === 'webgl-draw' ? 4 * unit : 0;
    const y = bounds.y >= h + gap ? bounds.y - h - gap : bounds.y + bounds.h + gap;
    label.style.left = x - bounds.x + 'px';
    label.style.top = Math.max(0, Math.min(frame.clientHeight - h, y)) - bounds.y + 'px';
  }
  new ResizeObserver(() => {
    if (!box.hidden && scene.selected?.bounds) positionLabel(scene.selected.bounds);
  }).observe($('viewport-preview'));
  function showBounds(node) {
    let count = 0,
      primary;
    for (const id of node && player.paused ? scene.selectedIds : []) {
      const member = id === node.id ? node : scene.inspected.get(id),
        b = member?.bounds;
      if (!b || member.visible === false || ![b.x, b.y, b.w, b.h].every(finite) || b.w <= 0 || b.h <= 0)
        continue;
      // Keep peer outlines mounted while the camera is moving.
      const outline = id === node.id ? box : (peers[count++] ||= element('div', 'selection-peer'));
      outline.dataset.kind = member.kind || '';
      outline.style.left = b.x + 'px';
      outline.style.top = b.y + 'px';
      outline.style.width = b.w + 'px';
      outline.style.height = b.h + 'px';
      if (outline === box) {
        primary = b;
      } else if (!outline.isConnected) frame.insertBefore(outline, box);
    }
    while (peers.length > count) peers.pop().remove();
    box.hidden = !primary;
    if (primary) {
      $('selection-label').textContent = node.name;
      positionLabel(primary);
    }
  }
  function showInspection(node, force = false) {
    const previous = scene.selected;
    scene.selected = node;
    const multiple = scene.selectedIds.size > 1;
    if (node) scene.inspected.set(node.id, node);
    $('camera-lens').hidden = multiple || !node?.lens;
    if (node?.lens) {
      $('lens-label').textContent = node.lens.key === 'fov' ? '视野角（°）' : '正交半高';
      if (force || previous?.id !== node.id || document.activeElement !== $('lens-value'))
        $('lens-value').value = node.lens.value;
    }
    if (previous?.id !== node?.id) tools.workbench?.selectNode(node);
    $('edit-object-material').hidden =
      multiple || !node || (review.active?.adapter !== 'cocos' && !node.materialTarget);
    $('inspect-empty').hidden = !!node;
    $('inspect-content').hidden = !node;
    if (node) {
      $('object-name').textContent = multiple
        ? '已选 ' + scene.selectedIds.size + ' 个对象'
        : node.name || '(未命名)';
      $('object-path').textContent = (multiple ? '主选 · ' : '') + (node.path || node.name || '');
      $('object-components').replaceChildren(...(node.components || []).map((c) => element('span', '', c)));
      const canvas = node.kind === 'dom' && node.components?.includes('canvas');
      const draws = [...scene.inspected.values()].some((n) => n.kind === 'canvas-draw');
      const webgl = [...scene.inspected.values()].some((n) => n.kind === 'webgl-draw');
      const inferred = [...scene.inspected.values()].some((n) => n.liveControl);
      $('live-pick-hint').hidden = !node.liveControl && !scene.nodeIndex.get(node.id)?.domLayers;
      $('canvas-scope').hidden = !inferred && !draws && !webgl && (multiple || !canvas);
      if (!tools.timeline?.active) $('transform-form').hidden = !!node.instance || inferred;
      if (inferred) {
        $('canvas-scope').textContent = multiple
          ? '选区包含临时识别的控件，仅支持批注。继续试玩时会取消这些控件的选中。'
          : '临时识别的控件，仅支持批注。继续试玩时会取消选中。';
      } else if (node.instance) {
        const { batch, index, total } = node.instance;
        $('canvas-scope').textContent =
          '第 ' +
          batch +
          ' 批 · 实例 ' +
          index +
          ' / ' +
          total +
          '。模型仅供审阅，可多选并关联批注。视口内按 F 聚焦，按 0 复位。';
      } else if (webgl)
        $('canvas-scope').textContent = '可多选模型或绘制项并批注。继续运行后将清除这些临时选区。';
      else if (draws)
        $('canvas-scope').textContent =
          '画布绘制项按最近绘制区域估算，可多选批注。继续运行后将清除这些临时选区。';
      else if (canvas)
        $('canvas-scope').textContent = node.hasCanvasLayers
          ? '已选中整张画布。可在层级中选择沙画区域、输送机或候桶架中的沙桶。'
          : '已选中整张画布。内部对象需由试玩提供 playableReviewScene 接口才能单独编辑。';
      if (!tools.timeline?.active && (force || previous?.id !== node.id || !editing.dirtyInputs)) {
        editing.dirtyInputs = false;
        for (const key of Object.keys(fields))
          axes.forEach((axis, i) => {
            const input = $('transform-' + key + '-' + axis.toLowerCase()),
              value = node[key]?.[i];
            input.value = finite(value) ? value : '';
            input.disabled = !canTransformSelection() || player.capabilities.transform === false;
          });
        $('transform-status').textContent =
          canTransformSelection() && player.capabilities.transform !== false
            ? multiple
              ? '数值调节作用于各对象的局部变换。拖动画面手柄时，已选子节点随父节点一起变换。'
              : review.active.adapter === 'custom' || node.layoutSelector
                ? '已应用的变换和显隐将随试玩导出。'
                : '变换和显隐仅供预览，可导出审阅记录。'
            : '选区包含无法编辑局部变换的对象';
      }
    } else {
      editing.dirtyInputs = false;
      $('object-components').replaceChildren();
    }
    showBounds(node);
    syncControls();
  }
  function inspectResponse(response, force = false) {
    if (
      response.id !== scene.selectedId ||
      response.ids?.length !== scene.selectedIds.size ||
      !response.ids.every((id) => scene.selectedIds.has(id))
    )
      return;
    scene.inspected = new Map(response.nodes.map((node) => [node.id, node]));
    if (scene.inspected.size !== scene.selectedIds.size) {
      applySelection([...scene.selectedIds].filter((id) => scene.inspected.has(id)));
      return;
    }
    showInspection(response.node, force);
  }
  function applySelection(ids, response = null) {
    scene.selectedIds = new Set(ids);
    scene.selectedId = ids.at(-1) ?? null;
    editing.dirtyInputs = false;
    if (scene.selectedId != null) expandAncestors(scene.selectedId);
    renderSelection(scene);
    if (response) {
      inspectResponse(response, true);
      return;
    }
    scene.inspected.clear();
    showInspection(null);
    if (scene.selectedId == null) {
      scene.rangeAnchor = null;
      post('clearSelection');
    } else post('inspect', { id: scene.selectedId, ids });
  }
  function selectObject(id, event = null, fromTree = false) {
    if (!player.ready || editing.busy) return;
    if (tools.timeline?.active) return tools.timeline.inspection.selectTree(id, event);
    const ids = selectionFor(scene, id, event, fromTree);
    if (!ids) return;
    if (!fromTree && id != null && !scene.treeOrder.includes(id)) $('tree-search').value = '';
    applySelection(ids);
    if (!fromTree && scene.selectedId === id) revealSelection();
  }

  return { showBounds, showInspection, inspectResponse, applySelection, selectObject };
}
