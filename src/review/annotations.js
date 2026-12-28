import { exportJSON } from '../storage/exports.js';
import { $, element } from '../ui/dom.js';
import { reviewBrush } from './brush.js';
import { stateTarget } from './object-note.js';
import { iso, clone } from '../host/values.js';
import { vectors, editable } from '../editor/vectors.js';
import { limits } from './metrics.js';
import { exportBundle, makeSummary, formatEdit } from './format.js';
import { captureReviewFrame, recordedNote } from '../timeline/history.js';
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
  const { request } = bridge;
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
    const row = recordWithCapture(
      'annotation',
      {
        ...recordedNote(frame),
        historyAction: action,
        submission: 'draft',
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
      },
      frame,
    );
    review.browseId = review.active.id;
    review.filter = 'review';
    renderSessions();
    renderJournal();
    saveNow();
    toast('历史批注已存草稿，现场保持不变');
    return row;
  }
  function annotate(event, stateNode) {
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
    // Automatic capture on seek, save, or close never submits a user's text.
    const submit = ['add-note', 'brush-save'].includes(event?.currentTarget?.id);
    saveAnnotation({
      submit,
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
    finishNote(submit ? '已提交批注' : '批注已暂存 · 可在「未提交」中继续编辑');
  }
  function saveObjectNote(text, { targets, recorded, context, capture }, submit) {
    if (recorded) tools.timeline.mark();
    saveAnnotation({
      text,
      target: targets.at(-1),
      targets,
      recorded,
      context,
      capture,
      objectNote: true,
      submit,
    });
    finishNote(submit ? '已提交对象批注' : '已暂存对象批注');
  }
  function saveAnnotation({ text, target, targets, drawing, recorded, context, capture, objectNote, submit }) {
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
    recordWithCapture(
      'annotation',
      {
        text,
        target,
        ...(targets?.length > 1 ? { targets } : {}),
        recentEvents,
        submission: submit ? 'submitted' : 'draft',
        ...context,
        ...(objectNote ? { objectNote } : {}),
        ...(drawing ? { drawing } : {}),
      },
      recorded,
      capture,
    );
  }
  function recordWithCapture(kind, data, frame, capture) {
    const session = review.active;
    return addRecord(kind, data, (row) => {
      const shot = capture || captureReviewFrame(frame, request);
      const nodes = row.targets || (row.target ? [row.target] : []);
      const sample =
        !frame && !capture && player.ready
          ? request('context', { ids: nodes.map((n) => n.id) }).then((info) => {
              row.frame = info.frame;
              row.elapsedMs = info.elapsedMs;
              row.paused = info.paused;
              row.frameSource = 'runtime';
              row.metrics = clone(info.metrics);
              for (const [i, target] of nodes.entries()) {
                const node = info.nodes?.[i];
                if (node?.id !== target.id) {
                  target.bounds = null;
                  continue;
                }
                target.transform = editable(node) ? vectors(node) : null;
                target.bounds = clone(node.bounds) || null;
                if (row.target?.id === node.id) Object.assign(row.target, target);
              }
            })
          : null;
      const task = Promise.allSettled([sample, shot])
        .then(async ([, result]) => {
          const p = result.value;
          if (!validAttachment(p?.image)) {
            row.screenshotOmitted = frame?.stateOnly ? 'state-only' : 'unavailable';
            return;
          }
          row.screenshot = row.drawing
            ? await reviewBrush.composite(p, row.drawing)
            : {
                scope: 'canvas',
                dataUrl: p.image,
                width: p.width,
                height: p.height,
                viewport: p.viewport,
                canvasRect: p.canvasRect,
              };
          const captured = review.sessions.flatMap((s) => s.records.filter((r) => r.screenshot));
          for (const old of captured.slice(0, Math.max(0, captured.length - limits.screenshots))) {
            delete old.screenshot;
            old.screenshotOmitted = 'capture-limit';
          }
        })
        .catch(() => {
          row.screenshotOmitted = 'unavailable';
        })
        .finally(() => {
          review.captures.delete(task);
          if (review.browseId === session.id && review.filter === 'review') renderJournal();
          scheduleSave();
        });
      review.captures.add(task);
      return task;
    });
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
    await Promise.allSettled([...review.captures]);
    const end = Date.now() + 2400;
    while (session === review.active && bridge.pendingCount && Date.now() < end)
      await new Promise((r) => setTimeout(r, 25));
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
    recordWithCapture,
    download,
    copySummary,
  };
}
