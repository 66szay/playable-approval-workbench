// Sampling runs on game time, encoding runs asynchronously. At most one regular
// sample and a final pause sample can be in flight, even with a slow encoder.
import { trackWebGL, paintRecording } from './recording-surface.js';
import { createRewind } from './rewind.js';
import { createStateRecorder } from './state-recorder.js';

// Compare against the last highlighted image as well as the last sample. A
// gradual transition can be significant even if neighbouring frames are close.
export function createHighlights() {
  let serial = 0,
    aspect = 0,
    anchor,
    previous;
  let sampled = -Infinity,
    changed = -Infinity,
    interacted = -Infinity;
  return (info, input, sample) => {
    // A final pause capture can finish painting before the previous DOM frame.
    if (info.serial <= serial) return null;
    serial = info.serial;
    const ms = info.metrics.elapsedMs;
    const ratio = info.viewport.width / info.viewport.height;
    const resize = aspect && (aspect < 1 !== ratio < 1 || Math.abs(ratio / aspect - 1) > 0.2);
    const action = input && ms - interacted >= 300;
    if (action) interacted = ms;
    if (!aspect || resize) aspect = ratio;
    let reason = resize ? 'resize' : action ? 'input' : null;
    if (!reason && !info.stop && ms - sampled < 150) return null;
    sampled = ms;
    let pixels;
    try {
      pixels = sample();
    } catch {
      // A readback failure must not interrupt encoding or input markers.
      return reason;
    }
    if (anchor && !reason && !info.stop) {
      let coverage = 0,
        difference = 0,
        step = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        let delta = 0;
        for (let c = i; c < i + 3; c++) {
          delta += Math.abs(pixels[c] - anchor[c]);
          step += Math.abs(pixels[c] - previous[c]);
        }
        if (delta >= 3 * 30) coverage++;
        difference += delta;
      }
      // Ignore local counters and small idle motions. Rapid cuts can appear
      // closer together than cumulative changes during a camera move.
      const count = pixels.length / 4;
      const cooldown = step >= count * 3 * 12 ? 650 : 1600;
      if (coverage >= count * 0.1 && difference >= count * 3 * 14 && ms - changed >= cooldown) {
        reason = 'change';
        changed = ms;
      }
    }
    if (!anchor || reason || info.stop) anchor = pixels;
    previous = pixels;
    return reason;
  };
}

export function createRecorder(options) {
  if (!window.__reviewImages) return createStateRecorder(options);
  const { clock, send, read, repeat, replay, inspectFrame } = options;
  const rewind = createRewind({ clock, send, replay });
  let enabled = true,
    serial = replay.plan?.highSerial || 0,
    busy = 0,
    last = -Infinity,
    failed = false;
  const gl = trackWebGL(() => enabled && !clock.paused);
  const pool = [];
  let highlight = createHighlights();
  let pendingInput = false,
    thumbnail;
  function samplePixels(canvas) {
    if (!thumbnail) {
      const small = document.createElement('canvas');
      small.width = small.height = 16;
      thumbnail = small.getContext('2d', { willReadFrequently: true });
    }
    thumbnail.drawImage(canvas, 0, 0, 16, 16);
    return thumbnail.getImageData(0, 0, 16, 16).data;
  }
  // Store a small colour signature inside the sandbox. The staging game must
  // render the target scene itself before the host releases the live game.
  function fingerprint(rgba) {
    let value = '';
    for (let i = 0; i < rgba.length; i += 4) value += String.fromCharCode(rgba[i], rgba[i + 1], rgba[i + 2]);
    return value;
  }
  async function render() {
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 640 / Math.max(innerWidth, innerHeight));
    canvas.width = Math.max(1, Math.round(innerWidth * ratio));
    canvas.height = Math.max(1, Math.round(innerHeight * ratio));
    await paintRecording(canvas.getContext('2d'), gl, innerWidth, innerHeight);
    return fingerprint(samplePixels(canvas));
  }
  function noteInput(event) {
    if (enabled && !clock.paused && event.isTrusted && !event.repeat) pendingInput = true;
  }
  for (const type of ['pointerdown', 'click', 'keydown']) window.addEventListener(type, noteInput, true);

  async function capture(stop = false) {
    if (
      replay.playing ||
      !enabled ||
      (!stop && (clock.paused || busy || document.readyState === 'loading')) ||
      busy >= 2 ||
      !document.body ||
      !innerWidth ||
      !innerHeight
    )
      return;
    const now = clock.gameTime();
    if (!stop && now - last < 80) return;
    last = now;
    const input = pendingInput;
    pendingInput = false;
    const metrics = read();
    const info = {
      serial: ++serial,
      metrics,
      stop,
      viewport: { width: innerWidth, height: innerHeight },
    };
    rewind.capture(info);
    const checkpoint = replay.capture(info, info.canRestore);
    // Snapshot geometry before the first await. Even an expensive DOM decode
    // must never pair the next scene's objects with this frame's image.
    if (inspectFrame) {
      try {
        const data = inspectFrame(info, input);
        if (data) info.objectData = data;
      } catch {
        // An optional game inspection hook must never interrupt recording.
      }
    }
    busy++;
    const canvas =
      pool.pop() ||
      (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
    try {
      const scale = Math.min(1, 640 / Math.max(innerWidth, innerHeight));
      canvas.width = Math.max(1, Math.round(innerWidth * scale));
      canvas.height = Math.max(1, Math.round(innerHeight * scale));
      info.surface = await paintRecording(canvas.getContext('2d'), gl, innerWidth, innerHeight);
      if (info.generation !== rewind.generation || !enabled) {
        rewind.discard(info.serial);
        replay.discard(info.serial);
        return;
      }
      let pixels;
      const readPixels = () => (pixels ||= samplePixels(canvas));
      if (checkpoint) checkpoint.pixels = fingerprint(readPixels());
      info.highlight = highlight(info, input, readPixels);
      const blob = canvas.convertToBlob
        ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.78 })
        : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.78));
      if (!blob || blob.size > 300000) throw Error('录制帧不可用');
      if (info.generation !== rewind.generation || !enabled) {
        rewind.discard(info.serial);
        replay.discard(info.serial);
        return;
      }
      send('recordedFrame', { ...info, blob, width: canvas.width, height: canvas.height });
      failed = false;
    } catch {
      rewind.discard(info.serial);
      replay.discard(info.serial);
      if (!failed) send('recordingError', {});
      failed = true;
    } finally {
      busy--;
      pool.push(canvas);
    }
  }
  // DOM, video, and interval-based games may never request animation frames.
  repeat(() => {
    if (enabled && !clock.paused && clock.gameTime() - last >= 115) capture();
  }, 60);
  document.addEventListener('DOMContentLoaded', () => capture(), { once: true });
  return {
    render,
    replayPlan({ serial: target, requestId, inspectOnly }) {
      const plan = replay.makePlan(target, rewind.generation + 1, serial, inspectOnly === true);
      send('replayPlan', { requestId, plan });
    },
    release: ({ first }) => {
      replay.release(first);
      rewind.releaseBefore(first);
    },
    invalidate: rewind.invalidate,
    resume() {
      rewind.resume();
      replay.resume();
    },
    restore(payload, closeCamera) {
      const result = rewind.restore(payload, closeCamera);
      last = -Infinity;
      pendingInput = false;
      highlight = createHighlights();
      return result;
    },
    sample: () => capture(),
    pause() {
      replay.pause();
      capture(true);
    },
    set({ active }) {
      enabled = !!active;
      pendingInput = false;
      last = -Infinity;
    },
  };
}
