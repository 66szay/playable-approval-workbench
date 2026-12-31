import '../source/sand-preview.js';
import '../ui/layout.js';
import '../ui/update.js';
import '../ui/theme.js';
import { $ } from '../ui/dom.js';
import { createBridge } from './bridge.js';
import { holdPlayable } from './reference-hold.js';
import { mountReviewFileDrop } from '../files/drop.js';
import { createPlayableImporter } from '../files/import.js';
import { reviewBrush } from '../review/brush.js';
import { reviewGizmo } from '../editor/gizmo.js';
import { reviewHierarchyIcons } from '../editor/icons.js';
import { createReviewWorldControls } from '../editor/world-controls.js';
import { createPickPreview } from '../editor/pick-preview.js';
import { createWorkspace } from '../workspace/index.js';
import { createMaterialPanel } from '../materials/panel.js';
import { clone } from './values.js';
import { editable } from '../editor/vectors.js';
import { createState } from './state.js';
import { createJournal } from '../review/journal.js';
import { createDrafts } from '../review/drafts.js';
import { createRecords } from '../review/records.js';
import { createAnnotations } from '../review/annotations.js';
import { bindObjectNote } from '../review/object-note.js';
import { createControls } from '../editor/controls.js';
import { createHierarchy } from '../editor/hierarchy.js';
import { createInspector } from '../editor/inspector.js';
import { createCommands } from '../editor/commands.js';
import { createGestures } from '../editor/gestures.js';
import { createTransformInputs } from '../editor/inputs.js';
import { createEvents } from './events.js';
import { createPreview } from './preview.js';
import { bindGameActions } from './frame.js';
import { createTimeline } from '../timeline/panel.js';
import { createAudioHistory } from '../timeline/audio-history.js';
import { createFrameInspector } from '../timeline/inspection.js';
import { createHistoryEdits } from '../approval/history-edits.js';
import { mountProjects } from '../projects/manager.js';

const state = createState();
const { review, player, scene, editing, tools } = state;
const bridge = createBridge({
  frame: () => player.iframe,
  session: () => review.active?.id,
  replies: [
    'inspection',
    'pickPreview',
    'visibility',
    'context',
    'capture',
    'material',
    'params',
    'cameraLens',
    'rewind',
    'replayPlan',
    'stateView',
    'statePreview',
  ],
});
const { post, request } = bridge;
let toastTimer = 0;
const objectRef = (node) =>
  node
    ? {
        id: node.id,
        name: node.name,
        path: node.path,
        components: clone(node.components || []),
        ...(node.layoutSelector ? { layoutSelector: node.layoutSelector } : {}),
        scripts: clone(node.scripts || []),
        roles: Array.from(reviewHierarchyIcons.roles(node, review.active?.adapter).keys()),
      }
    : null;
const chartState = () => review.sessions.find((s) => s.id === review.browseId) || review.active;
function canTransformSelection() {
  return editable(scene.selected) && [...scene.selectedIds].every((id) => editable(scene.inspected.get(id)));
}
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, 3600);
}
function changeMode(nextPause, nextPick, openWorld = false) {
  if (!player.ready || editing.busy) return;
  if ((!nextPause || nextPick) && tools.brush?.active) exitBrush();
  post('mode', { paused: nextPause, picking: nextPick, openWorld, pickBottom: player.pickBottom });
}
async function pauseForEdit() {
  if (player.paused || player.capabilities.pause === false) return;
  post('mode', { paused: true, picking: editing.transformTool === 'hand', pickBottom: player.pickBottom });
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 25));
    if (player.paused) return;
  }
  throw new Error('等待暂停超时，请重试');
}
const journal = createJournal({ state, chartState });
const { renderSessions, renderJournal } = journal;
const drafts = createDrafts({ state });
const { restore, saveNow, scheduleSave } = drafts;
const records = createRecords({ state, journal, drafts });
const { addRecord } = records;
const annotations = createAnnotations({
  state,
  chartState,
  objectRef,
  toast,
  bridge,
  journal,
  drafts,
  records,
  syncControls: (...args) => syncControls(...args),
});
const { annotate, exitBrush, download, copySummary } = annotations;
const controls = createControls({
  state,
  canTransformSelection,
  changeMode,
  annotations,
  editTransform: (...args) => editTransform(...args),
});
const { syncControls, chooseTool, shortcut } = controls;
const hierarchy = createHierarchy({
  state,
  objectRef,
  toast,
  bridge,
  drafts,
  records,
  annotations,
  controls,
  showInspection: (...args) => showInspection(...args),
  applySelection: (...args) => applySelection(...args),
  selectObject: (...args) => selectObject(...args),
});
const { renderTree, refreshVisibleRows } = hierarchy;
const inspector = createInspector({ state, bridge, canTransformSelection, controls, hierarchy });
const { showInspection, applySelection, selectObject } = inspector;
const commands = createCommands({
  state,
  objectRef,
  toast,
  bridge,
  canTransformSelection,
  pauseForEdit,
  drafts,
  records,
  annotations,
  controls,
  hierarchy,
  inspector,
});
const { editTransform, editLens } = commands;
const gestures = createGestures({
  state,
  objectRef,
  toast,
  bridge,
  canTransformSelection,
  drafts,
  records,
  controls,
  inspector,
});
const { beginGesture, previewGesture, finishGesture } = gestures;
const inputs = createTransformInputs({
  state,
  toast,
  bridge,
  canTransformSelection,
  pauseForEdit,
  controls,
  inspector,
  gestures,
});
const { buildTransformFields, endSlide } = inputs;
const events = createEvents({
  state,
  toast,
  bridge,
  changeMode,
  journal,
  drafts,
  records,
  controls,
  hierarchy,
  inspector,
});
const { receive } = events;
const preview = createPreview({
  state,
  toast,
  bridge,
  journal,
  drafts,
  records,
  annotations,
  controls,
  hierarchy,
  inspector,
  inputs,
  receive,
});
const { loadSource, sizeFrame } = preview;
const importFile = createPlayableImporter(loadSource, toast, (file) =>
  tools.workbench?.projects?.intercept(file),
);
function wire() {
  tools.fileDrop = mountReviewFileDrop(importFile, toast, (data) => tools.workbench.projects.drop(data));
  tools.pickPreview = createPickPreview($('viewport-preview'));
  tools.worldControls = createReviewWorldControls({
    post,
    request,
    pickPreview: tools.pickPreview,
    select: selectObject,
    selectedId: () => scene.selectedId,
    selectedKind: () => scene.nodeIndex.get(scene.selectedId)?.kind,
    toggle: (action) => {
      if (editing.busy || !player.ready || !player.capabilities.worldCamera) return;
      exitBrush();
      editing.transformTool = 'hand';
      changeMode(true, true);
      post('worldCamera', { action });
    },
  });
  window.addEventListener('blur', () => {
    if (editing.slide) endSlide(editing.slide.control, true);
  });
  $('camera-lens').onsubmit = (e) => {
    e.preventDefault();
    editLens();
  };
  const audio = createAudioHistory();
  tools.workbench = createWorkspace({
    audio,
    post,
    resumeLive() {
      if (tools.timeline.active) throw Error('请先返回现场或回溯到目标画面再托管');
      if (editing.busy || editing.dirtyInputs || tools.brush?.hasInk)
        throw Error('请先完成当前编辑或批注再托管');
      if (player.paused || player.picking) changeMode(false, false);
    },
    holdPlayable: () => holdPlayable(bridge, tools.timeline),
    createMaterialPanel,
    reviewFrame: () => tools.timeline.current,
    selection: () =>
      (tools.timeline.active ? tools.timeline.inspection.nodes : [...scene.inspected.values()]).map(
        (node) => ({
          ...objectRef(node),
          position: node.position,
          rotation: node.rotation,
          scale: node.scale,
          bounds: node.bounds,
        }),
      ),
    loadFile: importFile,
    jumpTo: (sessionId, row) => {
      if (sessionId !== review.active?.id) throw Error('这条记录属于其他试玩会话，无法定位到当前时间线。');
      tools.timeline.jump(row);
    },
    request,
    toast,
    record: addRecord,
    updateNote(sessionId, id, patch) {
      const session = review.sessions.find((s) => s.id === sessionId);
      const row = session?.records.find((r) => r.id === id);
      if (!row) return;
      if (patch) Object.assign(row, patch);
      else if (row.submission === 'draft') session.records.splice(session.records.indexOf(row), 1);
      if (review.browseId === sessionId) renderJournal();
      saveNow();
      return session === review.active;
    },
    chooseNode: selectObject,
    beforeExport: (action = '导出') => {
      if (editing.busy) throw Error('请等待当前对象操作完成后再' + action);
      if (editing.dirtyInputs) throw Error('局部变换有未提交的数值，请先点击「应用变换」或重新选择对象');
    },
    reload: (html, name, workspace) => loadSource(new TextEncoder().encode(html), name, 'variant', workspace),
  });
  const startStage = bindGameActions(importFile, tools.workbench, preview.closeGame);
  mountProjects(tools.workbench, {
    toast,
    reviewBusy: () =>
      player.paused || player.picking || tools.timeline?.active || review.captures.size ||
      editing.busy || editing.dirtyInputs || editing.slide || editing.gesture ||
      review.active?.records.some((row) => row.submission === 'draft'),
    cancelImport: importFile.cancel,
    closeGame: preview.closeGame,
    load: (bytes, name, info) => loadSource(bytes, name, 'project', info),
    async beforeExit() {
      if (tools.brush?.hasInk) annotate();
      await annotations.settleAttachments(review.active);
      saveNow();
      return !$('save-state').textContent.includes('不可用') || confirm('本地草稿未能保存，是否仍要继续？');
    },
    scope(enabled) {
      drafts.projectScope(enabled);
      renderSessions();
      renderJournal();
    },
    async snapshot(flush) {
      if (!review.active) return null;
      if (flush) annotate();
      const session = review.active;
      await annotations.settleAttachments(session);
      return structuredClone(session);
    },
  });
  reviewHierarchyIcons.legend($('type-legend'));
  setInterval(refreshVisibleRows, 700);
  tools.gizmo = reviewGizmo.mount($('frame-wrap'), {
    onBegin: beginGesture,
    onPreview: previewGesture,
    onCommit: (node, patch) => finishGesture(node, patch, false),
    onCancel: (node) => finishGesture(node, null, true),
  });
  document.querySelectorAll('button[data-tool]').forEach((button) => {
    button.addEventListener('click', () => chooseTool(button.dataset.tool));
  });
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
    const modified = event.ctrlKey || event.metaKey;
    const undo = modified && (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z');
    if (modified && !undo) return;
    const target = event.target;
    if (
      target?.isContentEditable ||
      target?.closest?.('textarea, input:not([type=checkbox],[type=range],[type=color])')
    )
      return;
    if (!undo && target?.id !== 'timeline-seek' && target?.closest?.('input,select')) return;
    if (shortcut(undo ? 'Undo' : event.code) || (undo && player.ready)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  const beforeMove = () => {
    if (tools.brush?.hasInk || $('note-text').value.trim()) annotate();
  };
  const proposals = createHistoryEdits({
    toast,
    record: (kind, data) => {
      review.browseId = review.active.id;
      review.filter = 'review';
      tools.timeline.mark();
      annotations.recordWithCapture(kind, data, tools.timeline.current);
      renderSessions();
      renderJournal();
      saveNow();
    },
  });
  tools.timeline = createTimeline({
    audio,
    showAudio: tools.workbench.showAudio,
    startStage,
    records: () => review.active?.records || [],
    events: () => review.active?.events || [],
    onReset: proposals.reset,
    post,
    request,
    replay: preview.replay,
    createInspector: (view) =>
      createFrameInspector({
        inspectFrame: preview.inspectFrame,
        hierarchy,
        toast,
        freeze: () => tools.timeline.freeze(),
        chooseHand: () => chooseTool('hand'),
        recordEdit: annotations.historyEdit,
        view,
        propose: proposals.open,
        sync: syncControls,
        beforeMove,
        save: (node) => annotations.recordState(node),
      }),
    matchViewport: preview.matchViewport,
    onRestore(frame) {
      editing.undoStack.length = 0;
      tools.workbench.restoreEdits(frame);
      scene.multiSelect = false;
      player.pickBottom = false;
      editing.transformTool = 'hand';
      applySelection([]);
      const session = review.active;
      for (const rows of [session.records, session.events, session.performance]) {
        for (const row of rows) {
          if (row.elapsedMs > frame.ms && row.supersededBy == null) row.supersededBy = frame.serial;
        }
      }
      for (const row of session.records) {
        if (row.supersededBy === frame.serial) tools.workbench.recordChanged(row, session);
      }
      review.browseId = session.id;
      addRecord('rewind', {
        text: '回溯到录制帧 ' + frame.serial + ' · 已暂停',
        recordedFrame: frame.serial,
        frame: frame.metrics.frame,
        elapsedMs: frame.ms,
      });
      renderSessions();
      renderJournal();
    },
    toast,
    pause() {
      editing.transformTool = 'hand';
      changeMode(true, true);
    },
    closeBrush: exitBrush,
    sync: syncControls,
    busy: () => !player.ready || editing.busy,
    canRestore: () => !editing.dirtyInputs,
    beforeMove,
  });
  tools.brush = reviewBrush.create({
    enter: () => (tools.timeline.active ? tools.timeline.freeze() : changeMode(true, false)),
    leave: controls.leaveBrush,
    save: annotate,
    change: syncControls,
  });
  window.addEventListener('message', receive);
  $('skill-guide-button').addEventListener('click', () => $('skill-guide').showModal());
  $('stage-import').addEventListener('click', () => $('file-input').click());
  $('import-button').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    importFile(file);
  });
  $('pause-button').addEventListener('click', () => {
    const pause = !player.paused;
    const camera = pause && player.capabilities.worldCamera;
    if (pause) editing.transformTool = 'hand';
    changeMode(pause, pause, camera);
  });
  $('refresh-tree').addEventListener('click', () => {
    if (tools.timeline.active) return tools.timeline.inspection.refresh();
    post('tree');
  });
  function toggleMulti(event) {
    if (tools.timeline.active) {
      tools.timeline.freeze();
      exitBrush();
      tools.timeline.inspection.toggleMulti();
      return;
    }
    scene.multiSelect = !scene.multiSelect;
    // Tree selection is also useful while playing. The viewport toggle always
    // enters inspection so touch users can add/remove objects immediately.
    if (scene.multiSelect && (player.paused || event.currentTarget.id === 'pick-multiple')) {
      if ($('world-overlay').hidden) chooseTool('hand');
      else exitBrush();
    }
    syncControls();
  }
  $('multi-select').addEventListener('click', toggleMulti);
  $('pick-multiple').addEventListener('click', toggleMulti);
  $('pick-bottom').addEventListener('click', () => {
    tools.pickPreview.clear();
    if (tools.timeline.active) tools.timeline.inspection.toggleBottom();
    else player.pickBottom = !player.pickBottom;
    chooseTool('hand');
    syncControls();
  });
  $('tree-search').addEventListener('input', renderTree);
  $('clear-selection').addEventListener('click', () => {
    if (tools.timeline.active) return tools.timeline.inspection.clear();
    applySelection([]);
  });
  $('attach-object').addEventListener('change', syncControls);
  $('note-text').addEventListener('input', () => {
    tools.workbench.projects?.changed();
    if (review.active) review.active.draft = $('note-text').value;
    syncControls();
    scheduleSave();
  });
  $('note-text').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      annotate();
    }
  });
  $('transform-form').addEventListener('submit', (e) => {
    e.preventDefault();
    editTransform(false);
  });
  $('undo-transform').addEventListener('click', () => editTransform(true));
  $('draft-note').addEventListener('click', annotate);
  $('add-note').addEventListener('click', annotate);
  bindObjectNote({ state, request, pauseForEdit, objectRef, toast, save: annotations.saveObjectNote });
  $('history-select').addEventListener('change', (e) => {
    review.browseId = e.target.value;
    renderJournal();
  });
  document.querySelectorAll('[data-filter]').forEach((button) =>
    button.addEventListener('click', () => {
      review.filter = button.dataset.filter;
      renderJournal();
    }),
  );
  $('copy-summary').addEventListener('click', copySummary);
  $('export-button').addEventListener('click', download);
  window.addEventListener('pagehide', () => {
    if (tools.brush?.hasInk) annotate();
    saveNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveNow();
  });
  // The compact brush controls can wrap on small screens. Recenter the layers
  // in this event, before a pointer can land in the next animation frame.
  $('brush-button').addEventListener('click', sizeFrame);
  $('brush-shape').addEventListener('change', sizeFrame);
  new ResizeObserver(sizeFrame).observe($('stage-well'));
}
restore();
review.browseId = review.sessions.at(-1)?.id || null;
buildTransformFields();
wire();
renderSessions();
renderJournal();
syncControls();
