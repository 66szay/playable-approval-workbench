import { $, element } from '../ui/dom.js';
import { finite } from '../host/values.js';
import { fields, axes } from './vectors.js';

export function createInspector({ state, bridge, canTransformSelection, controls, hierarchy }) {
  const { review, player, scene, editing, tools } = state;
  const { post } = bridge;
  const { syncControls } = controls;
  const { expandAncestors, renderTree } = hierarchy;
  function showBounds(node) {
    const box = $('selection-box'),
      frame = $('frame-wrap');
    for (const peer of frame.querySelectorAll('.selection-peer')) peer.remove();
    box.hidden = true;
    if (!node || !player.paused) return;
    for (const id of scene.selectedIds) {
      const member = id === node.id ? node : scene.inspected.get(id),
        b = member?.bounds;
      if (!b || member.visible === false || ![b.x, b.y, b.w, b.h].every(finite) || b.w <= 0 || b.h <= 0)
        continue;
      const outline = id === node.id ? box : element('div', 'selection-peer');
      outline.style.left = b.x + 'px';
      outline.style.top = b.y + 'px';
      outline.style.width = b.w + 'px';
      outline.style.height = b.h + 'px';
      if (outline === box) {
        const label = $('selection-label');
        label.textContent = node.name;
        box.hidden = false;
        // Keep the label inside the logical viewport even on a scaled canvas.
        label.style.maxWidth = Math.min(200, frame.clientWidth) + 'px';
        label.style.left = Math.max(-b.x, Math.min(0, frame.clientWidth - b.x - label.offsetWidth)) + 'px';
        label.style.bottom = b.y < label.offsetHeight ? 'auto' : '100%';
        label.style.top = b.y < label.offsetHeight ? '100%' : 'auto';
      } else frame.insertBefore(outline, box);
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
      $('canvas-scope').hidden = !draws && !webgl && (multiple || !canvas);
      if (webgl) $('canvas-scope').textContent = '可多选网格或绘制项并批注。继续运行后将清除这些临时选区。';
      else if (draws)
        $('canvas-scope').textContent =
          '画布绘制项按最近绘制区域估算，可多选批注。继续运行后将清除这些临时选区。';
      else if (canvas)
        $('canvas-scope').textContent = node.hasCanvasLayers
          ? '已选中整张画布。可在层级中选择沙画区域、输送机或候桶架中的沙桶。'
          : '已选中整张画布。内部对象需由试玩提供 playableReviewScene 接口才能单独编辑。';
      if (force || previous?.id !== node.id || !editing.dirtyInputs) {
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
    renderTree();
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
    const additive = !!event && (event.ctrlKey || event.metaKey || scene.multiSelect);
    if (id == null) {
      if (!additive && !event?.shiftKey) applySelection([]);
      return;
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
    applySelection([...ids]);
  }

  return { showBounds, showInspection, inspectResponse, applySelection, selectObject };
}
