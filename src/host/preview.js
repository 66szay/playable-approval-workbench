import { $ } from '../ui/dom.js';
import { readRuntime, mountFrame, showFrame } from './frame.js';
import { createReplay } from './replay.js';
import { createReviewViewport } from '../ui/viewport.js';
import { prepare } from '../source/index.js';
import { stagePreview } from '../source/stages.js';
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
  receive,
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
  const replay = createReplay({
    bridge,
    receive,
    drop: () => tools.fileDrop,
    adopt(candidate) {
      ++player.epoch;
      player.iframe = candidate;
      clearTimeout(inspectAfterResize);
      tools.worldControls.update({ active: false });
    },
  });
  let loadTicket = 0,
    runtimeCode = '';
  function clearPending() {
    bridge.reset();
  }
  let inspectAfterResize = 0;
  const viewport = createReviewViewport(() => {
    clearTimeout(inspectAfterResize);
    if (!player.paused || scene.selectedId == null || tools.timeline?.active) return;
    // Bounds measured at the old game resolution can point at a different object.
    // A change of visual scale alone keeps all of the logical bounds valid.
    showBounds(null);
    inspectAfterResize = setTimeout(() => {
      if (player.paused && scene.selectedId != null && !tools.timeline?.active)
        post('inspect', { id: scene.selectedId, ids: [...scene.selectedIds] });
    }, 80);
  });
  function sizeFrame() {
    viewport.render();
  }
  function resetModel() {
    clearTimeout(inspectAfterResize);
    if (editing.slide) clearSlide(editing.slide);
    editing.slide = null;
    tools.worldControls?.update({ active: false });
    editing.gesture = null;
    editing.transformTool = 'hand';
    tools.gizmo?.cancel();
    tools.brush?.close();
    player.ready = player.paused = player.picking = editing.dirtyInputs = editing.busy = false;
    player.pickBottom = false;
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
    $('note-text').disabled = !review.active;
    $('transform-status').textContent = '';
    renderTree();
    showInspection(null);
    syncControls();
  }
  async function unmount() {
    const ticket = ++loadTicket;
    if (review.active) {
      if (tools.timeline?.active) annotations.annotate();
      if (tools.workbench?.projects?.bound) annotations.annotate();
      exitBrush();
      if (review.captures.size) await settleAttachments(review.active);
      tools.workbench?.projects?.beforeReload(review.active);
      if (ticket !== loadTicket) return false;
      review.active.endedAt = iso();
      review.active.draft = $('note-text').value;
    }
    ++player.epoch;
    $('object-note-dialog').close();
    tools.timeline?.reset();
    replay.reset();
    tools.fileDrop.reset();
    player.iframe?.remove();
    player.iframe = null;
    review.active = null;
    return true;
  }
  async function closeGame() {
    if (!(await unmount())) return;
    tools.workbench.close();
    resetModel();
    renderSessions();
    renderJournal();
    drafts.saveNow();
    showFrame(null);
    setStatus('等待导入');
  }
  async function loadSource(bytes, name, kind, assetWorkspace = null) {
    let session = newSession(name, kind, bytes.byteLength),
      preview,
      doc,
      html;
    try {
      html = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
      if (!/<[a-z][\s\S]*>/i.test(html)) throw new Error('请选择包含 HTML 标记的单文件试玩');
      runtimeCode ||= readRuntime();
      preview = stagePreview(html, assetWorkspace?.stageId);
      if (preview.active) session.stage = preview.active;
      doc = prepare(html, session.id, runtimeCode, preview.id);
    } catch (err) {
      toast('载入失败 · ' + err.message);
      return;
    }
    if (!(await unmount())) return;
    review.active = session;
    review.sessions.push(session);
    review.browseId = review.active.id;
    resetModel();
    review.filter = 'review';
    renderSessions();
    renderJournal();
    tools.workbench.open(html, name, assetWorkspace, preview);
    tools.timeline.setPreview(preview);
    showFrame(name);
    setStatus('正在载入');
    sizeFrame();
    player.iframe = mountFrame(name, doc, 'selection-box');
    fingerprint(bytes, session);
    tools.workbench?.projects?.tagSession(session);
    addRecord('load', { text: '载入 ' + name });
    scheduleSave();
  }

  return {
    loadSource,
    sizeFrame,
    closeGame,
    matchViewport: viewport.match,
    replay: replay.restore,
    inspectFrame: replay.inspect,
  };
}
