import { validPictureSize } from '../picture.js';
import { visible } from '../recording-surface.js';

// Copy immediately after root.frameMove(0), in the same task as the WebGL
// draw. A non-preserved back buffer can disappear before the next callback.
function readLayer(ctx, source, width, height) {
  if (!source?.width || !source.height || source.isConnected === false || !visible(source)) return null;
  const box = source.getBoundingClientRect();
  // Match paintRecording's snapped CSS edges, including fractional OS scaling.
  const x = Math.round((box.left * width) / innerWidth);
  const y = Math.round((box.top * height) / innerHeight);
  const right = Math.abs(box.right - innerWidth) < 1 ? width : Math.round((box.right * width) / innerWidth);
  const bottom =
    Math.abs(box.bottom - innerHeight) < 1 ? height : Math.round((box.bottom * height) / innerHeight);
  if (!(right > x && bottom > y)) return null;
  const style = getComputedStyle(source);
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = Number(style.opacity);
  ctx.fillStyle = style.backgroundColor;
  ctx.fillRect(x, y, right - x, bottom - y);
  ctx.imageSmoothingEnabled = !['pixelated', 'crisp-edges'].includes(style.imageRendering);
  ctx.drawImage(source, x, y, right - x, bottom - y);
  // Resolve translucent pixels against the same background as the PNG. A
  // changed pixel must cover the old one even when the edit removes a sprite.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-over';
  for (const color of [
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.documentElement).backgroundColor,
    '#11171b',
  ]) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.globalCompositeOperation = 'source-over';
  return ctx.getImageData(0, 0, width, height);
}

function pixels({ data }) {
  return new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
}

// Lazily allocated for a single paused edit session. The baseline is always
// the unedited local redraw, never a prior patch or the original PNG, which
// may contain other effects that the local renderer cannot reproduce.
export function createCocosDelta(shot) {
  try {
    if (!shot || !validPictureSize(shot) || typeof OffscreenCanvas !== 'function') return null;
    const { width, height } = shot;
    const source = new WeakRef(window.cc.game.canvas);
    const viewportWidth = innerWidth,
      viewportHeight = innerHeight;
    const sourceWidth = source.deref().width,
      sourceHeight = source.deref().height;
    if (!viewportWidth || !viewportHeight || !sourceWidth || !sourceHeight) return null;
    const surface = new OffscreenCanvas(width, height);
    if (!surface.transferToImageBitmap) return null;
    const ctx = surface.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const initial = readLayer(ctx, source.deref(), width, height);
    if (!initial) return null;
    const base = pixels(initial);
    return () => {
      try {
        const canvas = source.deref();
        if (
          !canvas ||
          canvas !== window.cc.game.canvas ||
          innerWidth !== viewportWidth ||
          innerHeight !== viewportHeight ||
          canvas.width !== sourceWidth ||
          canvas.height !== sourceHeight
        )
          return null;
        const image = readLayer(ctx, canvas, width, height);
        if (!image) return null;
        const current = pixels(image);
        for (let i = 0; i < current.length; i++) {
          if (current[i] === base[i]) current[i] = 0;
        }
        ctx.putImageData(image, 0, 0);
        return surface.transferToImageBitmap();
      } catch {
        return null;
      }
    };
  } catch {
    return null;
  }
}
