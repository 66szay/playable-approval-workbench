import { $ } from '../ui/dom.js';
import { validPicture } from '../runtime/picture.js';

// The state viewer has no way to run the game's input trace. Only the
// explicit restore action in panel.js may instantiate a replacement game.
export function createStateView({ request, post, changed, missed }) {
  const screen = $('timeline-screen'),
    image = $('timeline-image');
  const canvas = document.createElement('canvas');
  canvas.id = 'timeline-picture';
  canvas.hidden = true;
  if (image.tagName !== 'IMG') image.append(canvas);
  let active,
    ready,
    drawing = false,
    queued,
    revision = 0;
  // Hot inspection data is local to this pause. Never share mutable engine
  // objects, IDs or results with a replacement game after restoring.
  const details = new Map();
  const decoded = new Map();
  let editable = false,
    editTask,
    pendingEdit,
    originalTree;
  let cachedRows = 0;
  function layout() {
    if (!active) return;
    const target = $('game-frame');
    if (!target) return;
    const preview = $('viewport-preview');
    preview.style.setProperty('--history-width', screen.style.width);
    preview.style.setProperty('--history-height', screen.style.height);
    preview.style.setProperty(
      '--history-scale-x',
      String(parseFloat(screen.style.width) / Math.max(1, target.clientWidth)),
    );
    preview.style.setProperty(
      '--history-scale-y',
      String(parseFloat(screen.style.height) / Math.max(1, target.clientHeight)),
    );
  }
  new ResizeObserver(layout).observe(screen);
  function reset() {
    revision++;
    editable = false;
    originalTree = null;
    pendingEdit = null;
    editTask?.abort();
    editTask = null;
    delete screen.dataset.edited;
    delete screen.dataset.editPending;
    if (ready) delete ready.picture;
    if (ready?.objectIndex?.temporary) delete ready.objectIndex;
    queued = ready = null;
    delete screen.dataset.picture;
    delete screen.dataset.projected;
    delete screen.dataset.partialCount;
    delete screen.dataset.unindexed;
    delete screen.dataset.rendered;
    delete screen.dataset.method;
    delete screen.dataset.wait;
    delete image.dataset.ready;
  }
  function leave() {
    if (!active) return;
    reset();
    active = null;
    canvas.hidden = true;
    canvas.width = canvas.height = 1;
    details.clear();
    for (const bitmap of decoded.values()) bitmap.close();
    decoded.clear();
    cachedRows = 0;
    delete document.body.dataset.stateView;
    post('stateView', { action: 'leave' });
  }
  function unavailable(reason) {
    canvas.hidden = true;
    screen.dataset.method = 'unavailable';
    screen.dataset.wait = reason || '此时刻没有缓存画面';
    delete document.body.dataset.stateView;
    changed();
  }
  async function draw() {
    if (drawing || !queued) return;
    drawing = true;
    const frame = queued,
      token = revision;
    queued = null;
    try {
      const result = await request('stateView', {
        action: 'show',
        serial: frame.serial,
        needIndex: !frame.objectIndex && frame.localState === '2d',
      });
      if (token !== revision || result.serial !== frame.serial) return;
      if (!result.method) {
        if (!missed(frame)) unavailable('状态已失效，无法在本地重绘');
        return;
      }
      const shot = result.picture;
      if (shot && validPicture(shot)) {
        const bitmap = decoded.get(frame) || (await createImageBitmap(shot.blob));
        if (token !== revision || bitmap.width !== shot.width || bitmap.height !== shot.height) {
          bitmap.close();
          if (token !== revision) return;
          throw Error('录制画面尺寸不符');
        }
        decoded.delete(frame);
        decoded.set(frame, bitmap);
        // Limit decoded RGBA memory as well as the count on dense displays.
        let pixels = 0;
        for (const item of decoded.values()) pixels += item.width * item.height;
        while (decoded.size > 4 || pixels > 8 * 1024 * 1024) {
          const oldest = decoded.keys().next().value;
          const item = decoded.get(oldest);
          pixels -= item.width * item.height;
          item.close();
          decoded.delete(oldest);
        }
        if (canvas.width !== bitmap.width) canvas.width = bitmap.width;
        if (canvas.height !== bitmap.height) canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        frame.picture = {
          blob: shot.blob,
          width: bitmap.width,
          height: bitmap.height,
          surface: shot.surface,
        };
        screen.dataset.picture = 'true';
        if (result.projected) screen.dataset.projected = 'true';
      }
      if (result.unindexed) screen.dataset.unindexed = 'true';
      if (Number.isSafeInteger(result.partialCount) && result.partialCount > 0)
        screen.dataset.partialCount = String(result.partialCount);
      editable = !!result.editable && (result.editableIds ? new Set(result.editableIds) : true);
      if (
        !frame.objectIndex &&
        typeof result.objectData === 'string' &&
        result.objectData.length <= 96 * 1024
      )
        frame.objectIndex = { text: result.objectData, temporary: true };
      canvas.hidden = !frame.picture;
      ready = frame;
      screen.dataset.method = result.method;
      screen.dataset.rendered = String(frame.serial);
      image.dataset.ready = 'true';
      changed();
    } catch (e) {
      if (token === revision) unavailable('历史状态读取失败 · ' + e.message);
    } finally {
      drawing = false;
      if (queued) draw();
    }
  }
  function show(frame, usable) {
    if (!frame?.stateOnly) return leave();
    if (active === frame) return;
    const previous = active;
    reset();
    active = frame;
    if (!usable) {
      if (previous) post('stateView', { action: 'leave' });
      return unavailable(frame.canRestore ? '此点仅有操作轨迹，可手动回溯' : frame.unavailable);
    }
    // Leave the last presentation visible through a burst of inputs. Its
    // hit regions and details are invalidated immediately, before the next draw.
    document.body.dataset.stateView = 'local';
    if (
      !previous ||
      previous.viewport.width !== frame.viewport.width ||
      previous.viewport.height !== frame.viewport.height
    )
      layout();
    queued = frame;
    draw();
  }
  function canPick(frame) {
    return ready === frame && screen.dataset.method !== '2d' && !screen.dataset.unindexed;
  }
  function canEdit(frame, id) {
    return (
      !!frame &&
      ready === frame &&
      !!editable &&
      (editable === true || (id == null ? editable.size > 0 : editable.has(id)))
    );
  }
  // One renderer call in flight. Every queued pointer move is a complete
  // preview, so the newest can supersede any unsent ones, including on undo.
  async function flushEdits() {
    if (!pendingEdit || editTask) return;
    const task = (editTask = new AbortController());
    const { frame, edits, ids, done } = pendingEdit;
    pendingEdit = null;
    const serial = frame.serial;
    let result;
    try {
      result = await request('stateView', { action: 'edit', serial, edits, ids }, task.signal);
      if (result.serial !== serial) throw Error('回放时间点已切换');
    } catch {
      if (task.signal.aborted) return;
      result = { applied: false };
      // A timeout does not imply that the renderer skipped the command.
      post('stateView', { action: 'edit', serial, edits: [] });
    }
    if (editTask !== task || ready !== frame) {
      result.patch?.close?.();
      return;
    }
    editTask = null;
    if (!result.applied) {
      pendingEdit = null;
      editable = false;
    }
    const edited = !!result.applied && edits.length > 0;
    // Always composite from the immutable recording, never a previous edit.
    // This preserves unrelated pixels even for non-reconstructible effects.
    const base = decoded.get(frame),
      patch = result.patch;
    const composite =
      edited &&
      base &&
      patch instanceof ImageBitmap &&
      patch.width === base.width &&
      patch.height === base.height;
    if (base && (!edited || composite)) {
      const ctx = canvas.getContext('2d');
      ctx.drawImage(base, 0, 0);
      if (composite) ctx.drawImage(patch, 0, 0);
    }
    patch?.close?.();
    canvas.hidden = (edited && !composite) || !frame.picture;
    const toggled = screen.hasAttribute('data-edited') !== edited;
    screen.toggleAttribute('data-edited', edited);
    if (!pendingEdit) delete screen.dataset.editPending;
    details.clear();
    cachedRows = 0;
    done(result, edits);
    if (toggled) changed();
    flushEdits();
  }
  function edit(frame, edits, ids, done) {
    if (!canEdit(frame)) return;
    pendingEdit = { frame, edits, ids, done };
    screen.dataset.editPending = '';
    flushEdits();
  }
  async function query(frame, data) {
    if (!canPick(frame)) throw Error('请等待当前状态重绘');
    const token = revision;
    const result = await request('stateView', { ...data, serial: frame.serial });
    if (token !== revision || ready !== frame || result.serial !== frame.serial) throw Error('已切换时间点');
    return result;
  }
  async function nodes(frame, action, ids) {
    if (!canPick(frame)) return [];
    if (action === 'tree' && originalTree && (editTask || screen.hasAttribute('data-edited')))
      return originalTree;
    const key = JSON.stringify([frame.serial, action, ids]);
    if (details.has(key) && !editTask) {
      if (action === 'tree') originalTree = details.get(key);
      return details.get(key);
    }
    const { nodes } = await query(frame, { action, ids });
    if (!Array.isArray(nodes)) return [];
    if (action === 'tree' && !editTask && !screen.hasAttribute('data-edited')) originalTree = nodes;
    if (
      !editTask &&
      !screen.hasAttribute('data-edited') &&
      nodes.length &&
      nodes.length <= 4000 &&
      !details.has(key)
    ) {
      while (details.size >= 24 || cachedRows + nodes.length > 4000) {
        const oldest = details.keys().next().value;
        cachedRows -= details.get(oldest).length;
        details.delete(oldest);
      }
      details.set(key, nodes);
      cachedRows += nodes.length;
    }
    return nodes;
  }
  return {
    show,
    leave,
    canPick,
    canEdit,
    edit,
    get edited() {
      return screen.hasAttribute('data-edited');
    },
    nodes,
    pick: (frame, point) => query(frame, { action: 'pick', ...point }),
    ready: (frame) => frame === ready,
    get method() {
      return screen.dataset.method;
    },
  };
}
