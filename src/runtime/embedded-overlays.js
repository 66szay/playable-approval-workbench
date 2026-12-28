import { installEmbeddedClock } from './embedded-clock.js';
import { pictureSize } from './picture.js';

let bridge;

// The bridge must acquire its own timers before the playable clock is installed.
export function installEmbeddedOverlays() {
  bridge = installEmbeddedClock();
  return (paused) => bridge.pause(paused);
}

export function visibleOverlays(visible) {
  if (!bridge || !window.cc?.director || !window.frames.length) return [];
  return Array.from(document.querySelectorAll('iframe[srcdoc][sandbox]')).filter(
    (frame) => bridge.has(frame) && visible(frame),
  );
}

// A modal is in the browser top layer, above even the redrawn game canvas.
// Keep its browsing context, focus, layout and open state intact. The rule
// also covers a pending dialog that finishes loading during a long seek.
export function maskLiveOverlays() {
  const style = document.createElement('style');
  style.textContent =
    'dialog[open]:has(iframe),dialog[open]:has(iframe)::backdrop,iframe[srcdoc][sandbox~="allow-scripts"]' +
    '{opacity:0!important;pointer-events:none!important;transition:none!important;backdrop-filter:none!important}';
  document.head.append(style);
  return () => style.remove();
}

// The caller has already copied the WebGL frame. Capture all geometry before
// yielding, and never keep a child Window, DOM tree or bitmap in the journal.
export async function compositeOverlays(ctx, frames, width, height) {
  const sx = ctx.canvas.width / width;
  const sy = ctx.canvas.height / height;
  if (frames.length > 4) throw Error('嵌入页面过多');
  const layers = frames.map((frame) => {
    const dialog = frame.closest('dialog[open]');
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const backdrop = dialog?.matches(':modal') && getComputedStyle(dialog, '::backdrop');
    const blur = /^blur\(([\d.]+)px\)$/.exec(backdrop?.backdropFilter)?.[1];
    return {
      frame,
      x: Math.round(box.left * sx),
      y: Math.round(box.top * sy),
      ...pictureSize(box.width * sx, box.height * sy),
      opacity: Number(style.opacity) * (dialog ? Number(getComputedStyle(dialog).opacity) : 1),
      blur: Math.min(40, Number(blur || 0) * sx),
      shade: backdrop?.backgroundColor,
      background: style.backgroundColor,
    };
  });
  const bitmaps = await Promise.all(
    layers.map(async (layer) => {
      try {
        return await bridge.capture(layer.frame, layer.width, layer.height);
      } catch {
        return null;
      }
    }),
  );
  ctx.save();
  try {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    for (const [i, layer] of layers.entries()) {
      const image = bitmaps[i];
      if (!image) throw Error('无法读取嵌入页面');
      ctx.globalAlpha = 1;
      if (layer.blur) {
        ctx.filter = 'blur(' + layer.blur + 'px)';
        ctx.drawImage(ctx.canvas, 0, 0);
        ctx.filter = 'none';
      }
      if (layer.shade) {
        ctx.fillStyle = layer.shade;
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      }
      ctx.globalAlpha = layer.opacity;
      ctx.fillStyle = layer.background;
      ctx.fillRect(layer.x, layer.y, layer.width, layer.height);
      ctx.drawImage(image, layer.x, layer.y, layer.width, layer.height);
    }
  } finally {
    ctx.restore();
    for (const image of bitmaps) image?.close();
  }
  return 'composite';
}
