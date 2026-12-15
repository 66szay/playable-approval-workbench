import { $ } from '../ui/dom.js';

export function createControls({ state, canTransformSelection, changeMode, annotations, editTransform }) {
  const { review, player, scene, editing, tools } = state;
  const { exitBrush } = annotations;
  const toolKeys = { KeyQ: 'hand', KeyW: 'move', KeyE: 'rotate', KeyR: 'scale' };
  function syncGizmo() {
    const drawing = $('brush-button')?.getAttribute('aria-pressed') === 'true';
    for (const button of document.querySelectorAll('button[data-tool]')) {
      button.disabled = !player.ready || editing.busy || player.capabilities.transform === false;
      button.setAttribute('aria-pressed', String(!drawing && editing.transformTool === button.dataset.tool));
    }
    tools.gizmo?.update({
      node: scene.selected,
      tool: editing.transformTool,
      enabled: Boolean(
        player.paused &&
          player.ready &&
          canTransformSelection() &&
          !player.picking &&
          !drawing &&
          (!editing.busy || editing.gesture?.input === 'gizmo') &&
          player.capabilities.transform !== false &&
          scene.selected.visible !== false,
      ),
    });
  }
  function chooseTool(tool) {
    if (!player.ready || editing.busy || player.capabilities.transform === false) return;
    exitBrush();
    editing.transformTool = tool;
    if (tool === 'hand' || !scene.selected) changeMode(true, true);
    else if (!player.paused || player.picking) changeMode(true, false);
    syncGizmo();
  }
  function shortcut(code) {
    if (!player.ready || document.querySelector('dialog[open]')) return false;
    if (code === 'Undo') {
      if (editing.busy) return false;
      if (tools.brush?.active) {
        tools.brush.undoStroke();
        return true;
      }
      if (!editing.undoStack.length || editing.dirtyInputs) return false;
      editTransform(true);
      return true;
    }
    if (!player.paused) return false;
    if (code === 'Escape') {
      if (tools.gizmo?.dragging) tools.gizmo.cancel();
      else if ($('brush-button')?.getAttribute('aria-pressed') === 'true') exitBrush();
      else if (!editing.busy) {
        editing.transformTool = 'hand';
        changeMode(true, false);
        syncGizmo();
      }
      return true;
    }
    if (!Object.hasOwn(toolKeys, code) || editing.busy) return false;
    chooseTool(toolKeys[code]);
    return true;
  }
  function setStatus(text, state) {
    $('status-label').textContent = text;
    $('status-dot').dataset.state = state || '';
  }
  function syncControls() {
    syncGizmo();
    if ($('multi-select')) {
      $('multi-select').disabled = !player.ready || editing.busy;
      $('multi-select').setAttribute('aria-pressed', String(scene.multiSelect));
    }
    tools.worldControls?.sync(player.ready && player.capabilities.worldCamera, editing.busy, player.picking);
    for (const slider of document.querySelectorAll('.axis input[type=range]')) {
      slider.disabled =
        !player.ready ||
        !canTransformSelection() ||
        player.capabilities.transform === false ||
        editing.dirtyInputs ||
        (editing.busy && editing.slide?.control !== slider);
    }
    for (const input of document.querySelectorAll('.axis input[type=number]')) input.readOnly = editing.busy;
    $('camera-lens').querySelector('button').disabled = editing.busy;
    $('pause-button').disabled = !player.ready || player.capabilities.pause === false || editing.busy;
    $('pick-button').disabled = !player.ready || player.capabilities.pick === false || editing.busy;
    $('pick-button').setAttribute('aria-pressed', String(player.picking));
    $('pause-label').textContent = player.paused ? '继续' : '暂停';
    $('pause-button').firstElementChild.textContent = player.paused ? '▶' : 'Ⅱ';
    $('refresh-tree').disabled = !player.ready || player.capabilities.tree === false || editing.busy;
    $('clear-selection').disabled = !scene.selectedId || editing.busy;
    $('attach-object').disabled = !scene.selected;
    tools.brush?.sync(
      player.ready && !editing.busy && player.capabilities.pause !== false,
      player.paused,
      player.picking,
    );
    $('add-note').disabled = !review.active || (!tools.brush?.hasInk && !$('note-text').value.trim());
    $('apply-transform').disabled =
      !player.ready || !canTransformSelection() || player.capabilities.transform === false || editing.busy;
    $('undo-transform').disabled = !player.ready || !editing.undoStack.length || editing.busy;
    $('note-context').textContent =
      scene.selected && $('attach-object').checked
        ? scene.selectedIds.size > 1
          ? '已选 ' + scene.selectedIds.size + ' 个对象'
          : '当前对象'
        : '当前画面';
    if (player.ready)
      setStatus(
        player.picking ? '点选中' : player.paused ? '已暂停' : '运行中',
        player.paused ? 'paused' : 'on',
      );
  }

  return { syncControls, chooseTool, shortcut, setStatus };
}
