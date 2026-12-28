import { $ } from '../ui/dom.js';

export function createControls({ state, canTransformSelection, changeMode, annotations, editTransform }) {
  const { review, player, scene, editing, tools } = state;
  const { exitBrush } = annotations;
  const toolKeys = { KeyQ: 'hand', KeyW: 'move', KeyE: 'rotate', KeyR: 'scale' };
  function canUseTool(tool) {
    if (!player.ready || editing.busy) return false;
    if (tools.timeline?.active) return tool === 'hand' || !!tools.timeline.inspection.edits?.editable;
    if (tool === 'hand') return player.capabilities.pick !== false;
    return player.capabilities.transform !== false && (!scene.selected || canTransformSelection());
  }
  function syncGizmo() {
    const drawing = $('brush-button')?.getAttribute('aria-pressed') === 'true';
    const history = tools.timeline?.active && tools.timeline.inspection;
    const selectedTool = history ? history.edits?.tool || 'hand' : editing.transformTool;
    for (const button of document.querySelectorAll('button[data-tool]')) {
      button.disabled = !canUseTool(button.dataset.tool);
      button.setAttribute(
        'aria-pressed',
        String(!drawing && (history || player.paused) && selectedTool === button.dataset.tool),
      );
    }
    tools.gizmo?.update({
      node: scene.selected,
      tool: editing.transformTool,
      enabled: Boolean(
        player.paused &&
          !history &&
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
    if (!canUseTool(tool)) return;
    exitBrush();
    if (tools.timeline?.active) {
      tools.timeline.freeze();
      tools.timeline.inspection.edits?.activate(tool);
      syncControls();
      return;
    }
    editing.transformTool = tool;
    if (tool === 'hand' || !scene.selected) changeMode(true, true);
    else if (!player.paused || player.picking) changeMode(true, false);
    syncGizmo();
  }
  function leaveBrush() {
    exitBrush();
    if (player.paused) chooseTool('hand');
  }
  function shortcut(code) {
    if (!player.ready || document.querySelector('dialog[open]')) return false;
    if ((tools.timeline?.active || code === 'KeyQ') && !['Escape', 'Undo'].includes(code)) {
      if (!Object.hasOwn(toolKeys, code) || !canUseTool(toolKeys[code])) return false;
      chooseTool(toolKeys[code]);
      return true;
    }
    if (code === 'Undo') {
      if (editing.busy) return false;
      if (tools.brush?.active) {
        tools.brush.undoStroke();
        return true;
      }
      if (tools.timeline?.active) {
        tools.timeline.inspection.edits?.undo();
        return true;
      }
      if (!editing.undoStack.length || editing.dirtyInputs) return false;
      editTransform(true);
      return true;
    }
    if (!player.paused) return false;
    if (code === 'Escape') {
      if (tools.timeline?.active && !tools.brush?.active) return false;
      if (tools.gizmo?.dragging) tools.gizmo.cancel();
      else if (tools.brush?.active) leaveBrush();
      else if (!editing.busy) {
        editing.transformTool = 'hand';
        changeMode(true, true);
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
    const replay = tools.timeline?.active;
    if (
      replay ||
      editing.busy ||
      tools.brush?.active ||
      !player.paused ||
      (!player.picking && $('world-overlay').hidden)
    )
      tools.pickPreview?.clear();
    const historical = replay && tools.timeline.inspection;
    const count = historical ? historical.nodes.length : scene.selectedIds.size;
    $('pick-bottom').disabled = !canUseTool('hand') || !!historical?.busy;
    $('pick-bottom').setAttribute('aria-pressed', String(historical ? historical.bottom : player.pickBottom));
    for (const button of [$('multi-select'), $('pick-multiple')]) {
      button.disabled = !player.ready || editing.busy;
      button.setAttribute('aria-pressed', String(historical ? historical.multi : scene.multiSelect));
    }
    tools.worldControls?.sync(player.ready && player.capabilities.worldCamera, editing.busy, player.picking);
    if (!historical) {
      for (const slider of document.querySelectorAll('.axis input[type=range]')) {
        slider.disabled =
          !player.ready ||
          !canTransformSelection() ||
          player.capabilities.transform === false ||
          editing.dirtyInputs ||
          (editing.busy && editing.slide?.control !== slider);
      }
      for (const input of document.querySelectorAll('.axis input[type=number]'))
        input.readOnly = editing.busy;
    }
    $('camera-lens').querySelector('button').disabled = editing.busy;
    $('pause-button').disabled = !player.ready || player.capabilities.pause === false || editing.busy;
    $('pause-label').textContent = replay ? '继续试玩' : player.paused ? '继续' : '暂停';
    $('pause-button').firstElementChild.textContent = player.paused ? '▶' : 'Ⅱ';
    $('refresh-tree').disabled = !player.ready || player.capabilities.tree === false || editing.busy;
    $('clear-selection').disabled = (historical ? !count : scene.selectedId == null) || editing.busy;
    const hasSelection = historical ? count > 0 : !!scene.selected;
    $('attach-object').disabled = !hasSelection;
    const objectNote = $('object-note-button');
    objectNote.hidden = !player.ready || !review.active || !hasSelection;
    objectNote.disabled = editing.busy || !!historical?.busy;
    tools.brush?.sync(
      player.ready && !editing.busy && player.capabilities.pause !== false,
      player.paused,
      !replay && player.picking,
    );
    $('draft-note').disabled = $('add-note').disabled =
      !review.active || !!historical?.busy || (!tools.brush?.hasInk && !$('note-text').value.trim());
    if (historical) historical.edits.sync();
    else {
      $('apply-transform').disabled =
        !player.ready || !canTransformSelection() || player.capabilities.transform === false || editing.busy;
      $('undo-transform').disabled = !player.ready || !editing.undoStack.length || editing.busy;
    }
    $('note-context').textContent = replay
      ? count && $('attach-object').checked
        ? '历史对象 × ' + count
        : '历史画面'
      : scene.selected && $('attach-object').checked
        ? scene.selectedIds.size > 1
          ? '已选 ' + scene.selectedIds.size + ' 个对象'
          : '当前对象'
        : '当前画面';
    if (player.ready)
      setStatus(replay ? '历史画面' : player.paused ? '已暂停' : '运行中', player.paused ? 'paused' : 'on');
  }

  return { syncControls, chooseTool, shortcut, setStatus, leaveBrush };
}
