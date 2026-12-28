import { nearestState } from './track.js';
import { retirementBatch } from '../runtime/state-budget.js';
import { attachment, validAttachment, validPicture, validPictureSize } from '../runtime/picture.js';

const retired = new WeakSet();
const pendingShots = new WeakMap();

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
  // Keep serialized hit data separate from the image budget. Consecutive equal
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
    if (frame.stateOnly) retired.add(frame);
    bytes -= frame.blob?.size || 0;
    releaseIndex(frame);
  }
  function add(frame) {
    const last = frames.at(-1);
    if (last && (frame.serial <= last.serial || frame.ms < last.ms)) return false;
    const data = frame.objectData;
    delete frame.objectData;
    delete frame.objectIndex;
    if (typeof data === 'string' && data.length > 0 && data.length <= 96 * 1024) {
      const block = last?.objectIndex?.text === data ? last.objectIndex : { text: data, count: 0 };
      frame.objectIndex = block;
      if (!block.count++) indexBytes += data.length * 2;
      (frame.stateOnly && frame.stop ? indexedStops : indexed).add(frame);
      while (indexBytes > maxIndexBytes && (indexed.size || indexedStops.size)) {
        const oldest = (indexed.size ? indexed : indexedStops).values().next().value;
        if (frame.stateOnly && indexed.size >= 8) {
          const serials = new Set(retirementBatch(Array.from(indexed, (f) => f.serial)));
          for (const f of indexed)
            if (serials.has(f.serial)) {
              releaseIndex(f);
              f.indexEvicted = true;
            }
        } else {
          releaseIndex(oldest);
          oldest.indexEvicted = true;
        }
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
        const firstLocal = frames.find((f) => f.localState);
        for (let i = 1; i < frames.length; i++) {
          const f = frames[i];
          if (i < 3072 && f !== firstLocal && !f.stop && !f.pin && !f.note && i % 2 === 1) {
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
    return nearestState(frames, ms) ?? null;
  }
  function clear() {
    // Another game can start its recording with the very same serial.
    for (const frame of frames) if (frame.stateOnly) retired.add(frame);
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
    recordingSurface: frame.picture?.surface || frame.surface,
  };
}

export async function captureReviewFrame(frame, request) {
  if (frame) {
    // Multiple notes can refer to a single frame, especially during undo.
    // Share just the in-flight rendering, never retain a second image cache.
    if (!pendingShots.has(frame))
      pendingShots.set(frame, recordedCapture(frame, request).finally(() => pendingShots.delete(frame)));
    return pendingShots.get(frame);
  }
  const shot = await request('capture');
  if (!validAttachment(shot?.image) || !validPictureSize(shot)) throw Error('当前画面无法截取');
  return shot;
}

export async function recordedCapture(frame, request) {
  let shot = frame.picture || frame;
  if (frame.stateOnly && !frame.picture && request) {
    // Do not substitute a hover thumbnail, diagram, adjacent frame or live
    // screenshot when the exact recorded state is missing.
    if (retired.has(frame)) throw Error('此录制帧已失效');
    const result = await request('statePreview', { serial: frame.serial, action: 'attachment' });
    if (retired.has(frame) || result?.serial !== frame.serial || result.diagram || !result.recording)
      throw Error('此录制帧没有可用原画');
    shot = result.recording;
  }
  if (!validPicture(shot)) throw Error('录制画面不可用');
  const { viewport } = frame;
  const bitmap = await createImageBitmap(shot.blob);
  const canvas = document.createElement('canvas');
  try {
    if (bitmap.width !== shot.width || bitmap.height !== shot.height) throw Error('录制画面尺寸不符');
    canvas.width = shot.width;
    canvas.height = shot.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    return { ...attachment(canvas), viewport, surface: shot.surface };
  } finally {
    bitmap.close();
  }
}
