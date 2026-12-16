import { paintRecording, trackWebGL, visible } from './recording-surface.js';

// Take the copy synchronously with the node sample, before the game can paint
// the next pose. Only compression and decoding of inert DOM layers are async.
// Keep the result with its state in the sandbox, outside the review journal.
export function createPictureSampler(recording) {
  const gl = trackWebGL(recording);
  const pool = [];
  let pending = 0,
    started = false;
  // Some loaders insert a blank canvas long before the engine is discoverable.
  // Inspect only the beginning, never read full-sized frames back on the CPU.
  function hasDetail(canvas) {
    try {
      const probe = document.createElement('canvas');
      probe.width = probe.height = 16;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(canvas, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      return data.some((v, i) => Math.abs(v - data[i % 4]) > 3);
    } catch {
      return true;
    }
  }
  function capture(info, engine) {
    if (pending >= (info.stop ? 3 : 2)) return;
    gl.flush();
    const layers = Array.from(document.querySelectorAll('canvas,video')).filter(visible);
    if (!layers.some((el) => el.localName === 'canvas' && el.width && el.height && gl.image(el))) return;
    const { width, height } = info.viewport;
    const scale = Math.min(1, 800 / Math.max(width, height));
    const canvas =
      pool.pop() ||
      (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    if (!started && !info.stop) {
      const ready = layers.some((el) => {
        const image = gl.image(el);
        return image && el.localName === 'canvas' && hasDetail(image);
      });
      if (!ready) {
        pool.push(canvas);
        return null;
      }
      started = true;
    }
    const painted = paintRecording(canvas.getContext('2d'), gl, width, height, {
      layers,
      canvasOnly: engine,
      composite: !engine,
    });
    ++pending;
    return painted
      .then(async (surface) => {
        const blob = canvas.convertToBlob
          ? await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.88 })
          : await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
        if (blob?.size && blob.size <= 295000 && blob.type === 'image/jpeg')
          return { blob, width: canvas.width, height: canvas.height, surface };
      })
      .catch(() => undefined)
      .finally(() => {
        pool.push(canvas);
        --pending;
      });
  }
  return { capture };
}
