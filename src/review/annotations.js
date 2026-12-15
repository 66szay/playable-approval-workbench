import { $, element } from '../ui/dom.js';
import { reviewBrush } from './brush.js';
import { iso, clone } from '../host/values.js';
import { vectors, editable } from '../editor/vectors.js';
import { limits } from './metrics.js';
import { exportBundle, makeSummary } from './format.js';
import { recordedCapture, recordedNote } from '../timeline/history.js';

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
  function annotate() {
    const text = $('note-text').value.trim(),
      drawing = tools.brush?.snapshot();
    if ((!text && !drawing) || !review.active) return;
    const recorded = tools.timeline.mark();
    const target = !recorded && $('attach-object').checked ? objectRef(scene.selected) : null;
    if (target) {
      target.transform = editable(scene.selected) ? vectors(scene.selected) : null;
      target.bounds = clone(scene.selected.bounds) || null;
    }
    const session = review.active,
      recentEvents = session.events
        .filter((e) => e.supersededBy == null && (!recorded || e.elapsedMs <= recorded.ms))
        .slice(-8)
        .map((e) => ({
          kind: e.kind,
          name: e.name,
          detail: clone(e.detail),
          elapsedMs: e.elapsedMs,
          frame: e.frame,
        }));
    const targets =
      target && scene.selectedIds.size > 1
        ? [...scene.inspected.values()].map((node) => ({
            ...objectRef(node),
            transform: editable(node) ? vectors(node) : null,
            bounds: clone(node.bounds) || null,
          }))
        : null;
    const record = addRecord('annotation', {
      text,
      target,
      ...(targets ? { targets } : {}),
      recentEvents,
      viewport: { width: player.iframe.clientWidth, height: player.iframe.clientHeight },
      frameSource: 'latest-sample',
      ...(recorded ? recordedNote(recorded) : {}),
      ...(drawing ? { drawing } : {}),
    });
    if (recorded) {
      const requestId = record.id;
      review.captureTimers.set(
        requestId,
        setTimeout(() => review.captureTimers.delete(requestId), 6000),
      );
      recordedCapture(recorded)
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
    tools.brush?.clear();
    $('note-text').value = '';
    review.active.draft = '';
    review.browseId = review.active.id;
    review.filter = 'review';
    renderSessions();
    renderJournal();
    syncControls();
    saveNow();
    toast(drawing ? '画笔标记已记录' : '批注已记录');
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
      if (
        !row ||
        typeof p.image !== 'string' ||
        p.image.length > 400000 ||
        !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(p.image)
      )
        return;
      row.screenshot = row.drawing
        ? await reviewBrush.composite(p, row.drawing)
        : { scope: 'canvas', dataUrl: p.image, width: p.width, height: p.height };
    } catch {
      return;
    } finally {
      clearTimeout(review.captureTimers.get(p.requestId));
      review.captureTimers.delete(p.requestId);
    }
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
    const data = exportBundle(session),
      json = JSON.stringify(data, null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
    const link = element('a');
    link.href = url;
    const base = session.source.name.replace(/\.html?$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
    link.download = base + '-审阅记录-' + iso().slice(0, 19).replace(/[:T]/g, '-') + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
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

  return { annotate, exitBrush, settleAttachments, attachCapture, download, copySummary };
}
