import { paintRecording, trackWebGL, visible } from './recording-surface.js';
import { encodeRecording, sizeRecording } from './picture.js';

// Copy the main canvas synchronously with the node sample. Child-frame reads
// and encoding share the same in-flight limit, including the extra pause slot.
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
  function capture(info, engine, overlays) {
    if (pending >= (info.stop ? 3 : 2)) return;
    gl.flush();
    const layers = Array.from(document.querySelectorAll('canvas,video')).filter(visible);
    if (!layers.some((el) => el.localName === 'canvas' && el.width && el.height && gl.image(el))) return;
    const { width, height } = info.viewport;
    const canvas =
      pool.pop() ||
      (typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
    sizeRecording(canvas, width, height);
    if (!started && !info.stop && !overlays?.length) {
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
      overlays,
      canvasOnly: engine,
      composite: !engine,
    });
    ++pending;
    return painted
      .then(async (surface) => ({ ...(await encodeRecording(canvas)), surface }))
      .catch(() => undefined)
      .finally(() => {
        pool.push(canvas);
        --pending;
      });
  }
  return { capture };
}
