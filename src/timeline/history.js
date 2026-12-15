// Store compressed frames only for this preview. The journal keeps individual
// annotated images separately and never serializes the entire recording.
export function createHistory({ maxMs = 120000, maxBytes = 48 * 1024 * 1024, maxCount = 1600 } = {}) {
  const frames = [];
  let bytes = 0;
  function add(frame) {
    const last = frames.at(-1);
    if (last && (frame.serial <= last.serial || frame.ms < last.ms)) return false;
    frames.push(frame);
    bytes += frame.blob.size;
    while (
      frames.length &&
      (frames.length > maxCount || bytes > maxBytes || frame.ms - frames[0].ms > maxMs)
    ) {
      bytes -= frames.shift().blob.size;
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
    bytes = frames.length = 0;
  }
  function truncate(frame) {
    const at = frames.indexOf(frame);
    if (at < 0) throw Error('回溯点已移出录制缓存');
    for (const obsolete of frames.splice(at + 1)) bytes -= obsolete.blob.size;
    frame.stop = true;
  }
  return { frames, add, nearest, clear, truncate };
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
