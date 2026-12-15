import { $ } from '../ui/dom.js';
import { readRuntime, mountFrame } from './frame.js';
import { createReviewViewport } from '../ui/viewport.js';
import { prepare } from '../source/index.js';
import { iso } from './values.js';
import { newSession } from '../review/session.js';

export function createPreview({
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
}) {
  const { review, player, scene, editing, tools } = state;
  const { post } = bridge;
  const { renderSessions, renderJournal } = journal;
  const { scheduleSave } = drafts;
  const { addRecord, fingerprint } = records;
  const { exitBrush, settleAttachments } = annotations;
  const { syncControls, setStatus } = controls;
  const { renderTree } = hierarchy;
  const { showBounds, showInspection } = inspector;
  const { clearSlide } = inputs;
  let loadTicket = 0,
    runtimeCode = '';
  function clearPending() {
    bridge.reset();
    for (const t of review.captureTimers.values()) clearTimeout(t);
    review.captureTimers.clear();
  }
  let inspectAfterResize = 0;
  const viewport = createReviewViewport(() => {
    clearTimeout(inspectAfterResize);
    if (!player.paused || !scene.selectedId) return;
    // Bounds measured at the old game resolution can point at a different object.
    // A change of visual scale alone keeps all of the logical bounds valid.
    showBounds(null);
    inspectAfterResize = setTimeout(() => {
      if (player.paused && scene.selectedId)
        post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
    }, 80);
  });
  function sizeFrame() {
    viewport.render();
  }
  function resetModel() {
    if (editing.slide) clearSlide(editing.slide);
    editing.slide = null;
    tools.worldControls?.update({ active: false });
    editing.gesture = null;
    editing.transformTool = 'move';
    tools.gizmo?.cancel();
    tools.brush?.close();
    player.ready = player.paused = player.picking = editing.dirtyInputs = editing.busy = false;
    player.capabilities = {};
    player.metric = {};
    scene.nodeList = [];
    scene.nodeIndex.clear();
    scene.children.clear();
    scene.expanded.clear();
    editing.undoStack = [];
    scene.selectedId = null;
    scene.selected = null;
    scene.selectedIds.clear();
    scene.inspected.clear();
    scene.rangeAnchor = null;
    scene.multiSelect = false;
    clearPending();
    for (const key of ['fps-value', 'draw-value', 'frame-value']) $(key).textContent = '—';
    $('adapter-label').textContent = '等待连接';
    $('tree-search').value = '';
    $('note-text').value = '';
    $('transform-status').textContent = '';
    renderTree();
    showInspection(null);
    syncControls();
  }
  async function loadSource(bytes, name, kind, assetWorkspace = null) {
    let session = newSession(name, kind, bytes.byteLength),
      doc,
      html;
    try {
      html = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
      if (!/<[a-z][\s\S]*>/i.test(html)) throw new Error('请选择包含 HTML 标记的单文件试玩');
      runtimeCode ||= readRuntime();
      doc = prepare(html, session.id, runtimeCode);
    } catch (err) {
      toast('载入失败 · ' + err.message);
      return;
    }
    const ticket = ++loadTicket;
    if (review.active) {
      exitBrush();
      if (review.captureTimers.size) await settleAttachments(review.active);
      if (ticket !== loadTicket) return;
      review.active.endedAt = iso();
      review.active.draft = $('note-text').value;
    }
    ++player.epoch;
    tools.fileDrop.reset();
    player.iframe?.remove();
    player.iframe = null;
    review.active = session;
    review.sessions.push(session);
    review.browseId = review.active.id;
    resetModel();
    review.filter = 'review';
    renderSessions();
    renderJournal();
    tools.workbench.open(html, name, assetWorkspace);
    $('file-name').textContent = name;
    $('file-name').title = name;
    setStatus('正在载入');
    player.iframe = mountFrame(name, doc, 'selection-box');
    $('stage-empty').hidden = true;
    $('frame-wrap').hidden = false;
    sizeFrame();
    fingerprint(bytes, session);
    addRecord('load', { text: '载入 ' + name });
    scheduleSave();
  }

  return { loadSource, sizeFrame };
}
