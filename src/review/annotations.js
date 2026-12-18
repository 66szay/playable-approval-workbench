import { exportJSON } from '../storage/exports.js';
import { $, element } from '../ui/dom.js';
import { reviewBrush } from './brush.js';
import { stateTarget } from './object-note.js';
import { iso, clone } from '../host/values.js';
import { vectors, editable } from '../editor/vectors.js';
import { limits } from './metrics.js';
import { exportBundle, makeSummary, formatEdit } from './format.js';
import { recordedCapture, recordedNote } from '../timeline/history.js';
import { validAttachment } from '../runtime/picture.js';

export function createAnnotations({
  state,
  chartState,
  objectRef,
  toast,
  bridge,
  journal,
  drafts,
  records,
  syncControls,
}) {
  const { review, player, scene, tools } = state;
  const { request, post } = bridge;
  const { renderSessions, renderJournal } = journal;
  const { saveNow, scheduleSave } = drafts;
  const { addRecord } = records;
  function recordState(node) {
    if (tools.timeline.current && tools.timeline.inspection.nodes.includes(node)) annotate(null, node);
  }
  function historyEdit(action, nodes, details) {
    const frame = tools.timeline.current;
    if (
      !frame ||
      !review.active ||
      !nodes.length ||
      !nodes.every((n) => n.history?.recordedFrame === frame.serial)
    )
      return;
    tools.timeline.mark();
    const targets = nodes.map(stateTarget);
    const target = targets.at(-1);
    const change = details.changes?.at(-1) || details;
    const visibility = typeof details.after?.localVisible === 'boolean';
    const message = visibility ? (details.after.localVisible ? '显示' : '隐藏') : formatEdit(change);
    const row = addRecord('annotation', {
      ...recordedNote(frame),
      historyAction: action,
      text: [
        '历史批注',
        action === 'undo' ? (visibility ? '撤销显隐' : '撤销变换') : '',
        target.name,
        targets.length > 1 ? '共 ' + targets.length + ' 个对象' : '',
        message,
      ]
        .filter(Boolean)
        .join(' · '),
      target,
      ...(targets.length > 1 ? { targets } : {}),
      ...clone(details),
      ...(frame.stateOnly ? { screenshotOmitted: 'state-only' } : {}),
    });
    review.browseId = review.active.id;
    review.filter = 'review';
    renderSessions();
    renderJournal();
    saveNow();
    toast('已记录历史批注，现场保持不变');
    return row;
  }
  function annotate(_event, stateNode) {
    const text = $('note-text').value.trim() || (stateNode ? '对象状态 · ' + stateNode.name : ''),
      drawing = tools.brush?.snapshot();
    if ((!text && !drawing) || !review.active) return;
    const recorded = tools.timeline.mark();
    const attach = stateNode || $('attach-object').checked;
    const historical = recorded && attach ? tools.timeline.inspection.nodes.map(stateTarget) : [];
    const target = recorded ? historical.at(-1) || null : attach ? objectRef(scene.selected) : null;
    if (!recorded && target) {
      target.transform = editable(scene.selected) ? vectors(scene.selected) : null;
      target.bounds = clone(scene.selected.bounds) || null;
    }
    const targets = recorded
      ? historical.length > 1
        ? historical
        : null
      : target && scene.selectedIds.size > 1
        ? [...scene.inspected.values()].map((node) => ({
            ...objectRef(node),
            transform: editable(node) ? vectors(node) : null,
            bounds: clone(node.bounds) || null,
          }))
        : null;
    saveAnnotation({
      text,
      target,
      targets,
      drawing,
      recorded,
      context: recorded
        ? recordedNote(recorded)
        : {
            viewport: { width: player.iframe.clientWidth, height: player.iframe.clientHeight },
            frameSource: 'latest-sample',
          },
    });
    tools.brush?.clear();
    $('note-text').value = '';
    review.active.draft = '';
    finishNote(stateNode ? '历史对象状态已记录' : drawing ? '画笔标记已记录' : '批注已记录');
  }
  function saveObjectNote(text, { targets, recorded, context, capture }) {
    if (recorded) tools.timeline.mark();
    saveAnnotation({
      text,
      target: targets.at(-1),
      targets,
      recorded,
      context,
      capture,
      objectNote: true,
    });
    finishNote('对象批注已记录');
  }
  function saveAnnotation({ text, target, targets, drawing, recorded, context, capture, objectNote }) {
    const session = review.active,
      recentEvents = session.events
        .filter(
          (e) => e.supersededBy == null && (context.elapsedMs == null || e.elapsedMs <= context.elapsedMs),
        )
        .slice(-8)
        .map((e) => ({
          kind: e.kind,
          name: e.name,
          detail: clone(e.detail),
          elapsedMs: e.elapsedMs,
          frame: e.frame,
        }));
    const record = addRecord('annotation', {
      text,
      target,
      ...(targets?.length > 1 ? { targets } : {}),
      recentEvents,
      ...context,
      ...(objectNote ? { objectNote } : {}),
      ...(drawing ? { drawing } : {}),
    });
    if (recorded?.stateOnly && !recorded.picture) {
      record.screenshotOmitted = 'state-only';
    } else if (recorded || capture) {
      const requestId = record.id;
      review.captureTimers.set(
        requestId,
        setTimeout(() => review.captureTimers.delete(requestId), 6000),
      );
      (capture || recordedCapture(recorded))
        .then((image) => attachCapture({ ...image, requestId }))
        .catch(() => attachCapture({ requestId }));
    } else if (player.ready) {
      request('context', { id: target?.id })
        .then((context) => {
          record.frame = context.frame;
          record.elapsedMs = context.elapsedMs;
          record.paused = context.paused;
          record.frameSource = 'runtime';
          record.metrics = clone(context.metrics);
          if (target && context.node?.id === target.id) {
            target.transform = editable(context.node) ? vectors(context.node) : null;
            target.bounds = clone(context.node.bounds) || null;
          }
          if (review.browseId === session.id && review.filter === 'review') renderJournal();
          scheduleSave();
        })
        .catch(() => {}); // The nearest completed sample stays available after a frame unload.
      const timeout = setTimeout(() => review.captureTimers.delete(record.id), 6000);
      review.captureTimers.set(record.id, timeout);
      post('capture', { requestId: record.id });
    }
  }
  function finishNote(message) {
    review.browseId = review.active.id;
    review.filter = 'review';
    renderSessions();
    renderJournal();
    syncControls();
    saveNow();
    toast(message);
  }
  function exitBrush() {
    if (!tools.brush?.active) return;
    if (tools.brush.hasInk) annotate();
    tools.brush.close();
    syncControls();
  }
  async function settleAttachments(session) {
    const end = Date.now() + 2400;
    while (
      session === review.active &&
      (review.captureTimers.size || bridge.pendingCount) &&
      Date.now() < end
    )
      await new Promise((r) => setTimeout(r, 25));
  }
  async function attachCapture(p) {
    if (!review.captureTimers.has(p.requestId)) return;
    const session = review.active,
      row = session.records.find((r) => r.id === p.requestId);
    try {
      if (!row || !validAttachment(p.image)) return;
      row.screenshot = row.drawing
        ? await reviewBrush.composite(p, row.drawing)
        : { scope: 'canvas', dataUrl: p.image, width: p.width, height: p.height };
    } catch {
      return;
    } finally {
      clearTimeout(review.captureTimers.get(p.requestId));
      review.captureTimers.delete(p.requestId);
    }
    tools.workbench?.recordChanged(row, session);
    const captured = review.sessions.flatMap((s) => s.records.filter((r) => r.screenshot));
    for (const old of captured.slice(0, Math.max(0, captured.length - limits.screenshots))) {
      delete old.screenshot;
      old.screenshotOmitted = 'capture-limit';
    }
    if (review.browseId === session.id && review.filter === 'review') renderJournal();
    scheduleSave();
  }
  async function download() {
    const session = chartState();
    if (!session) return;
    if (session === review.active && (tools.brush?.hasInk || tools.timeline.active)) annotate();
    await settleAttachments(session);
    const base = session.source.name.replace(/\.html?$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    try {
      await exportJSON(
        base + '-审阅记录-' + iso().slice(0, 19).replace(/[:T]/g, '-') + '.json',
        exportBundle(session),
      );
    } catch (e) {
      toast(e.message);
      return;
    }
    saveNow();
    toast('已导出 ' + session.source.name + ' 的审阅记录');
  }
  async function copySummary() {
    if (chartState() === review.active && (tools.brush?.hasInk || tools.timeline.active)) annotate();
    const text = makeSummary(chartState());
    if (!text) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard');
      await navigator.clipboard.writeText(text);
      toast('已复制所选会话的 AI 摘要');
    } catch {
      const field = element('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.append(field);
      field.focus();
      field.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        /* Download remains available. */
      }
      field.remove();
      $('copy-summary').focus();
      toast(ok ? '已复制所选会话的 AI 摘要' : '浏览器未允许复制，可用导出 JSON 获取审阅内容');
    }
  }

  return {
    annotate,
    saveObjectNote,
    recordState,
    historyEdit,
    exitBrush,
    settleAttachments,
    attachCapture,
    download,
    copySummary,
  };
}
