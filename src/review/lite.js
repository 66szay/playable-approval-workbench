import { exportJSON } from '../storage/exports.js';
import { reviewBrush } from './brush.js';
import { captureReviewFrame, recordedNote } from '../timeline/history.js';
import { validAttachment } from '../runtime/picture.js';
// Keep only author-created annotations for the current file, in memory.
export const createLiteReview = ({ uid, toast, request, pause, timeline, onRecord, changed }) => {
  const $ = (id) => document.getElementById(id);
  const note = $('note-text'),
    download = $('export-button'),
    counter = $('note-count');
  const iso = () => new Date().toISOString();
  const captures = new Set(),
    limit = 12;
  let active,
    stage,
    ready = false,
    paused = false,
    exporting = false,
    elapsedMs = null,
    runStart = 0,
    exported = 0;
  let fingerprint;
  const brush = reviewBrush.create({
    enter() {
      $('lite-note').hidden = false;
      if (!paused) pause();
    },
    leave: close,
    save: () => annotate(false, true),
    change: sync,
  });

  function hasDraft() {
    return brush.hasInk || !!note.value.trim();
  }
  function unsaved() {
    return hasDraft() || (active?.records.length || 0) > exported;
  }
  function sync() {
    brush.sync(ready, paused, false);
    const count = active?.records.length || 0;
    counter.hidden = !count;
    counter.textContent = '已记 ' + count + ' 条';
    $('brush-save').hidden = !brush.hasInk;
    $('add-note').hidden = brush.hasInk;
    $('add-note').disabled = !ready || !note.value.trim();
    $('draft-note').disabled = !ready || !hasDraft();
    download.disabled = !ready || exporting || !(count || hasDraft());
  }
  function close() {
    if (!brush.active) return;
    annotate();
    brush.close();
    $('lite-note').hidden = true;
    sync();
  }
  async function attach(row, session, recorded) {
    const p = await captureReviewFrame(recorded, request);
    if (session !== active || !validAttachment(p.image)) return;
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
    const shots = session.records.filter((r) => r.screenshot);
    for (const oldest of shots.slice(0, -limit)) {
      delete oldest.screenshot;
      oldest.screenshotOmitted = 'capture-limit';
    }
  }
  function annotate(silent = false, submit = false) {
    if (!active || !hasDraft()) return;
    const recorded = timeline.mark(),
      drawing = brush.snapshot(),
      frame = $('game-frame');
    const row = {
      id: uid(),
      kind: 'annotation',
      submission: submit ? 'submitted' : 'draft',
      ...(stage && { stage }),
      at: iso(),
      elapsedMs,
      frame: null,
      paused,
      metrics: {},
      target: null,
      text: note.value.trim(),
      recentEvents: [],
      viewport: { width: frame.clientWidth, height: frame.clientHeight },
      ...(recorded ? recordedNote(recorded) : {}),
      ...(drawing ? { drawing } : {}),
    };
    active.records.push(row);
    const session = active;
    changed?.();
    const shot = attach(row, active, recorded)
      .catch(() => {
        row.screenshotOmitted = recorded?.stateOnly ? 'state-only' : 'unavailable';
      })
      .finally(() => captures.delete(shot));
    captures.add(shot);
    onRecord?.(row, session, shot);
    note.value = '';
    brush.clear();
    sync();
    if (!silent) toast(submit ? '已提交批注' : '已暂存批注 · 在审批面板继续编辑');
  }
  async function save() {
    if (exporting || !active) return;
    exporting = true;
    annotate(true);
    sync();
    const session = active,
      records = session.records.slice();
    try {
      await Promise.allSettled([fingerprint, ...captures]);
      const bundle = {
        schemaVersion: 1,
        exportedAt: iso(),
        activeSessionId: session.id,
        units: { elapsedMs: 'ms', rotation: 'degrees', bounds: 'iframe CSS pixels', transforms: 'local' },
        limits: {
          eventsPerSession: 0,
          recentPerformanceSamples: 0,
          performanceBuckets: 0,
          canvasSnapshotsAcrossSessions: limit,
        },
        sessions: [{ ...session, records }],
      };
      const base = session.source.name.replace(/\.html?$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
      await exportJSON(base + '-审阅记录-' + iso().slice(0, 19).replace(/[:T]/g, '-') + '.json', bundle);
      if (session === active) exported = records.length;
      toast('已导出 ' + records.length + ' 条审阅批注');
    } catch (e) {
      toast('导出失败 · ' + e.message);
    } finally {
      exporting = false;
      sync();
    }
  }
  download.onclick = save;
  note.oninput = sync;
  $('draft-note').onclick = () => annotate();
  $('add-note').onclick = () => annotate(false, true);
  $('close-note').onclick = close;
  window.addEventListener('keydown', (event) => {
    if (
      !brush.active ||
      event.defaultPrevented ||
      event.isComposing ||
      document.querySelector('dialog[open]')
    )
      return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    if (event.key === 'Enter' && event.target === note) {
      event.preventDefault();
      annotate();
      return;
    }
    if (
      event.target?.isContentEditable ||
      event.target?.closest?.('textarea,input:not([type=checkbox],[type=color])')
    )
      return;
    if (event.code === 'KeyZ' || event.key?.toLowerCase() === 'z') {
      event.preventDefault();
      if (!event.repeat) brush.undoStroke();
    }
  });
  sync();
  return {
    annotate,
    updateNote(sessionId, id, patch) {
      if (sessionId !== active?.id) return;
      const row = active.records.find((r) => r.id === id);
      if (!row) return;
      if (patch) Object.assign(row, patch);
      else if (row.submission === 'draft') {
        const index = active.records.indexOf(row);
        if (index < runStart) runStart--;
        active.records.splice(index, 1);
        sync();
      }
      exported = 0;
      return true;
    },
    get runRecords() {
      return active?.records.slice(runStart) || [];
    },
    async snapshot(flush) {
      if (flush) annotate(true);
      const entry = active;
      await Promise.allSettled([fingerprint, ...captures]);
      return entry ? structuredClone({ ...entry, draft: note.value }) : null;
    },
    archived(entry) {
      if (entry && active?.id === entry.id) exported = entry.records.length;
    },
    close,
    beforeLoad(reload, action = '换包') {
      if (
        !reload &&
        unsaved() &&
        !confirm('当前试玩有未导出的批注。' + action + '会清除这些批注，是否继续？')
      )
        return false;
      if (reload) close();
      return true;
    },
    async settle() {
      await Promise.allSettled([...captures]);
    },
    unload() {
      active = fingerprint = null;
      ready = paused = false;
      note.value = '';
      brush.close();
      $('lite-note').hidden = true;
      sync();
    },
    open(id, name, html, reload, currentStage) {
      stage = currentStage;
      ready = paused = false;
      elapsedMs = null;
      note.value = '';
      brush.close();
      $('lite-note').hidden = true;
      if (!reload || !active) {
        const bytes = new TextEncoder().encode(html);
        const source = { name, kind: 'import', sizeBytes: bytes.length };
        active = {
          id,
          startedAt: iso(),
          endedAt: null,
          source,
          adapter: null,
          capabilities: { pause: true },
          draft: '',
          records: [],
          events: [],
          performance: [],
          dropped: { events: 0, performance: 0 },
          metricsSource: null,
          performanceHistory: { bucketMs: 5000, overall: {}, buckets: [] },
        };
        exported = 0;
        fingerprint = crypto.subtle
          ?.digest('SHA-256', bytes)
          .then((hash) => {
            source.sha256 = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
          })
          .catch(() => {});
      }
      // Restart keeps notes for export but serial numbers are local to a single recording.
      runStart = active.records.length;
      sync();
    },
    playback(stopped, ms) {
      ready = true;
      paused = stopped;
      elapsedMs = Number.isFinite(ms) ? ms : null;
      sync();
    },
  };
};
