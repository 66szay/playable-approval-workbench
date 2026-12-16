// Store compressed frames only for this preview. The journal keeps individual
// annotated images separately and never serializes the entire recording.
export function createHistory({
  maxMs = 120000,
  maxBytes = 48 * 1024 * 1024,
  maxCount = 1600,
  maxIndexBytes = 8 * 1024 * 1024,
} = {}) {
  const frames = [],
    dropped = [];
  // Keep serialized hit data separate from the JPEG budget. Consecutive equal
  // screens share their string. Parse only the frame the reviewer clicks.
  const indexed = new Set(),
    indexedStops = new Set();
  let bytes = 0,
    indexBytes = 0;
  function releaseIndex(frame) {
    if (!indexed.delete(frame) && !indexedStops.delete(frame)) return;
    const block = frame.objectIndex;
    if (!--block.count) indexBytes -= block.text.length * 2;
    delete frame.objectIndex;
  }
  function release(frame) {
    bytes -= frame.blob?.size || 0;
    releaseIndex(frame);
  }
  function add(frame) {
    const last = frames.at(-1);
    if (last && (frame.serial <= last.serial || frame.ms < last.ms)) return false;
    const data = frame.objectData;
    delete frame.objectData;
    delete frame.objectIndex;
    if (typeof data === 'string' && data.length > 0 && data.length <= 16 * 1024) {
      const block = last?.objectIndex?.text === data ? last.objectIndex : { text: data, count: 0 };
      frame.objectIndex = block;
      if (!block.count++) indexBytes += data.length * 2;
      (frame.stateOnly && frame.stop ? indexedStops : indexed).add(frame);
      while (indexBytes > maxIndexBytes && (indexed.size || indexedStops.size)) {
        const oldest = (indexed.size ? indexed : indexedStops).values().next().value;
        releaseIndex(oldest);
        oldest.indexEvicted = true;
      }
    }
    frames.push(frame);
    bytes += frame.blob?.size || 0;
    if (frame.stateOnly) {
      // Keep the beginning and all recent points. Compact older ordinary
      // samples before sacrificing stops, pins and review notes.
      if (frames.length > 4096) {
        let keep = 1;
        let removed = 0;
        for (let i = 1; i < frames.length; i++) {
          const f = frames[i];
          if (i < 3072 && !f.stop && !f.pin && !f.note && i % 2 === 1) {
            release(f);
            dropped.push(f.serial);
            removed++;
          } else frames[keep++] = f;
        }
        frames.length = keep;
        if (!removed) {
          const at = frames.findIndex((f, i) => i > 0 && !f.stop && !f.note && !f.pin);
          const [obsolete] = frames.splice(at > 0 && at < frames.length - 1 ? at : 1, 1);
          release(obsolete);
          dropped.push(obsolete.serial);
        }
      }
      return true;
    }
    while (
      frames.length &&
      (frames.length > maxCount || bytes > maxBytes || frame.ms - frames[0].ms > maxMs)
    ) {
      release(frames.shift());
    }
    return true;
  }
  // The slider follows elapsed game time even at a variable capture rate.
  function nearest(ms) {
    if (!frames.length) return null;
    let lo = 0,
      hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid].ms < ms) lo = mid + 1;
      else hi = mid;
    }
    return lo && ms - frames[lo - 1].ms < frames[lo].ms - ms ? frames[lo - 1] : frames[lo];
  }
  function clear() {
    dropped.length = 0;
    indexed.clear();
    indexedStops.clear();
    bytes = indexBytes = frames.length = 0;
  }
  function truncate(frame) {
    const at = frames.indexOf(frame);
    if (at < 0) throw Error('回溯点已移出录制缓存');
    for (const obsolete of frames.splice(at + 1)) release(obsolete);
    frame.stop = true;
  }
  return {
    frames,
    takeDropped: () => dropped.splice(0),
    add,
    nearest,
    clear,
    truncate,
    stats: () => ({ bytes, indexBytes, count: frames.length }),
  };
}

export function timecode(ms, detail = true) {
  const pad = (n) => String(Math.floor(n)).padStart(2, '0');
  return pad(ms / 60000) + ':' + pad((ms / 1000) % 60) + (detail ? '.' + pad((ms / 10) % 100) : '');
}

export function recordedNote(frame) {
  return {
    frameSource: 'recording',
    recordedFrame: frame.serial,
    frame: frame.metrics.frame,
    metrics: { ...frame.metrics },
    elapsedMs: frame.ms,
    viewport: { ...frame.viewport },
    paused: true,
    recordingSurface: frame.surface,
  };
}

export function recordedCapture({ blob, width, height, viewport }) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ image: reader.result, width, height, viewport });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
