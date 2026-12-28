// Lazily redraw only the visible cards or current hover, never each sample.
// Bound bitmap storage independently of the simulation and 2D hit indexes.
export function createStatePreviews(request) {
  const cache = new Map(),
    jobs = new Map(),
    targets = new WeakMap();
  let generation = 0,
    scheduled = 0,
    busy = false;
  function reset() {
    generation++;
    cancelAnimationFrame(scheduled);
    scheduled = 0;
    for (const result of cache.values()) result?.bitmap?.close();
    cache.clear();
    jobs.clear();
  }
  function paint(canvas, frame, result) {
    if (targets.get(canvas) !== frame || !canvas.isConnected) return;
    const bitmap = result?.bitmap;
    canvas.hidden = true;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (bitmap) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      ctx.drawImage(bitmap, 0, 0);
    } else {
      // Custom snapshots may offer a hit index without an independent renderer.
      if (!frame.objectIndex) return;
      let rows;
      try {
        rows = JSON.parse(frame.objectIndex.text).nodes;
      } catch {
        return;
      }
      if (!Array.isArray(rows)) return;
      const { width, height } = frame.viewport;
      const ratio = Math.min(192 / width, 232 / height);
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      ctx.fillStyle = '#172537';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (const node of rows.slice(0, 64)) {
        const b = node?.bounds;
        if (!b || node.visible === false || ![b.x, b.y, b.w, b.h].every(Number.isFinite)) continue;
        ctx.fillStyle = '#6bb5ed35';
        ctx.strokeStyle = '#89c9f7';
        const rect = [b.x * ratio, b.y * ratio, b.w * ratio, b.h * ratio];
        ctx.fillRect(...rect);
        ctx.strokeRect(...rect);
        count++;
      }
      if (!count) return;
    }
    const diagram = !bitmap || result.diagram;
    canvas.dataset.kind = result?.picture ? '录制画面' : diagram ? '对象示意' : '状态预览';
    canvas.dataset.serial = frame.serial;
    canvas.setAttribute('aria-label', canvas.dataset.kind + ' #' + frame.serial);
    canvas.hidden = false;
  }
  function schedule() {
    if (!busy && !scheduled && jobs.size) scheduled = requestAnimationFrame(run);
  }
  async function run() {
    scheduled = 0;
    const frame = jobs.keys().next().value;
    if (!frame) return;
    const token = generation;
    const active = () => [...(jobs.get(frame) || [])].some((c) => targets.get(c) === frame && c.isConnected);
    if (!active()) {
      jobs.delete(frame);
      schedule();
      return;
    }
    busy = true;
    let result;
    try {
      const card = [...jobs.get(frame)].every((canvas) => canvas.closest('.tl-key'));
      const data = await request('statePreview', { serial: frame.serial, action: card ? 'card' : 'hover' });
      const bitmap = data?.bitmap;
      if (
        token !== generation ||
        data?.serial !== frame.serial ||
        (bitmap && (!(bitmap instanceof ImageBitmap) || bitmap.width > 192 || bitmap.height > 232))
      ) {
        bitmap?.close?.();
        return;
      }
      result = data;
    } catch {
      /* A failed preview must not block the timeline. */
    } finally {
      busy = false;
      if (token === generation) {
        if (result?.bitmap && !result.compact) {
          cache.set(frame, result);
          if (cache.size > 16) {
            const oldest = cache.keys().next().value;
            cache.get(oldest).bitmap.close();
            cache.delete(oldest);
          }
        }
        const pending = jobs.get(frame);
        jobs.delete(frame);
        for (const target of pending || []) paint(target, frame, result);
        // A hover may have joined a card request while it was in flight.
        // Never reuse the inexpensive live miniature as the detailed preview.
        if (result?.compact) {
          result.bitmap?.close();
          for (const target of pending || [])
            if (targets.get(target) === frame && target.isConnected && !target.closest('.tl-key'))
              show(target, frame);
        }
      }
      schedule();
    }
  }
  function show(canvas, frame) {
    targets.set(canvas, frame);
    canvas.hidden = true;
    if (!frame?.localState) return;
    if (cache.has(frame)) {
      const result = cache.get(frame);
      cache.delete(frame);
      cache.set(frame, result);
      paint(canvas, frame, result);
      return;
    }
    if (!jobs.has(frame)) jobs.set(frame, new Set());
    jobs.get(frame).add(canvas);
    schedule();
  }
  return { show, reset };
}
