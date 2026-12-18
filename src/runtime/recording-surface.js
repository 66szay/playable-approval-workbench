import { pictureSize } from './picture.js';

// Keep the most recently painted back buffer, including on frames where only
// a 2D HUD changes. Do not request preserveDrawingBuffer on the game's behalf.
export function trackWebGL(isRecording) {
  const surfaces = new WeakMap();
  const pending = new Set();
  const proto = HTMLCanvasElement.prototype;
  const getContext = proto.getContext;
  proto.getContext = function (kind, ...args) {
    const context = Reflect.apply(getContext, this, [kind, ...args]);
    if (context && /^(experimental-)?webgl2?$/i.test(kind) && !surfaces.has(this)) observe(this, context);
    return context;
  };

  function observe(canvas, context) {
    const surface = { context, image: null, wrapped: false };
    surfaces.set(canvas, surface);
    function reset() {
      pending.delete(canvas);
      surface.image = null;
    }
    function configure() {
      reset();
      // Check the actual context, not the options passed to getContext. A
      // preserved buffer is already readable at sample time, even when idle.
      try {
        if (context.getContextAttributes?.()?.preserveDrawingBuffer === true) {
          surface.image = canvas;
          return;
        }
      } catch {
        // Unknown attributes require the same protection as a discarded buffer.
      }
      if (surface.wrapped) return;
      surface.wrapped = true;
      for (const method of [
        'clear',
        'drawArrays',
        'drawElements',
        'drawRangeElements',
        'drawArraysInstanced',
        'drawElementsInstanced',
        'blitFramebuffer',
        'clearBufferfv',
      ]) {
        const original = context[method];
        if (typeof original !== 'function') continue;
        context[method] = function (...params) {
          if (!pending.has(canvas) && surface.image !== canvas && isRecording()) {
            if (!pending.size) queueMicrotask(flush);
            pending.add(canvas);
          }
          return Reflect.apply(original, this, params);
        };
      }
    }
    canvas.addEventListener('webglcontextlost', reset);
    canvas.addEventListener('webglcontextrestored', configure);
    configure();
  }

  function flush() {
    for (const source of pending) {
      if (!source.isConnected || !source.width || !source.height) continue;
      const surface = surfaces.get(source);
      if (surface.context.isContextLost?.()) continue;
      try {
        const copy = surface.image || document.createElement('canvas');
        const { width: w, height: h } = pictureSize(source.width, source.height);
        if (copy.width !== w || copy.height !== h) {
          copy.width = w;
          copy.height = h;
        }
        const ctx = copy.getContext('2d');
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(source, 0, 0, w, h);
        surface.image = copy;
      } catch {
        surface.image = null;
      }
    }
    pending.clear();
  }
  return {
    flush,
    image(canvas) {
      const surface = surfaces.get(canvas);
      if (!surface) return canvas;
      return surface.context.isContextLost?.() ? null : surface.image;
    },
  };
}

export function visible(element) {
  const box = element.getBoundingClientRect();
  return (
    box.width &&
    box.height &&
    box.right > 0 &&
    box.bottom > 0 &&
    box.left < innerWidth &&
    box.top < innerHeight &&
    element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false
  );
}

// Serialize only a small, inert visual copy. No game script, iframe or
// executable HTML crosses the sandbox. Leave the actual canvases to drawImage.
function domImage(hasCanvas, firstCanvas, background = false) {
  const skip = 'script,iframe,object,embed,link,meta,base,title,template,noscript,audio,source';
  if (hasCanvas) {
    // Canvas-only playables (including WebGL + HUD) never need SVG decoding.
    const other = document.body.querySelectorAll(':not(canvas,video,style,' + skip + ')');
    if (
      ![...other].some((el) => !el.querySelector('canvas,video') && visible(el)) &&
      ![...document.body.childNodes].some((el) => el.nodeType === 3 && el.data.trim())
    )
      return null;
  }
  const scratch = document.implementation.createHTMLDocument('');
  const animated = new Set(document.getAnimations().map((animation) => animation.effect?.target));
  let count = 0;
  function copy(node) {
    if (++count > 2500) throw Error('DOM 过大');
    if (node.nodeType === 3) return scratch.createTextNode(node.data);
    if (node.nodeType !== 1 || node.matches(skip)) return;
    const item = scratch.importNode(node, false);
    for (const attr of [...item.attributes]) {
      if (/^on|^srcdoc$/i.test(attr.name)) item.removeAttribute(attr.name);
    }
    if (node.matches('canvas,video')) item.style.setProperty('opacity', '0', 'important');
    // A full-bleed background sibling before a canvas must never cover it.
    // Keep placeholders in both passes so grid/flex layout stays identical.
    if (firstCanvas && !node.contains(firstCanvas) && !node.matches('style,head')) {
      const behind = !!(firstCanvas.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
      if (behind !== background) item.style.setProperty('visibility', 'hidden', 'important');
    }
    if (node.matches('input,textarea,select,[contenteditable],[role=textbox]')) {
      item.removeAttribute('value');
      item.style.setProperty('opacity', '0', 'important');
      return item;
    }
    if (animated.has(node)) {
      const current = getComputedStyle(node);
      for (const key of [
        'opacity',
        'transform',
        'scale',
        'rotate',
        'translate',
        'left',
        'top',
        'color',
        'background-color',
      ])
        item.style.setProperty(key, current.getPropertyValue(key), 'important');
    }
    for (const child of node.childNodes) {
      const nested = copy(child);
      if (nested) item.append(nested);
    }
    return item;
  }
  const html = copy(document.documentElement);
  const style = scratch.createElement('style');
  style.textContent =
    '*{animation:none!important;transition:none!important}' +
    (hasCanvas ? 'html,body{background:transparent!important}' : '');
  html.append(style);
  const markup = new XMLSerializer().serializeToString(html);
  if (markup.length > 2500000) throw Error('DOM 素材过大');
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    innerWidth +
    '" height="' +
    innerHeight +
    '"><foreignObject width="100%" height="100%">' +
    markup +
    '</foreignObject></svg>';
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  return img;
}

export async function paintRecording(ctx, gl, width, height, options = {}) {
  const w = ctx.canvas.width,
    h = ctx.canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const colors = [
    getComputedStyle(document.body).backgroundColor,
    getComputedStyle(document.documentElement).backgroundColor,
    '#11171b',
  ];
  gl.flush();
  const layers = (options.layers || Array.from(document.querySelectorAll('canvas,video')))
    .filter(visible)
    .map((el) => ({ el, style: getComputedStyle(el) }))
    .sort((a, b) => (Number(a.style.zIndex) || 0) - (Number(b.style.zIndex) || 0));
  let painted = 0;
  for (const { el, style } of layers) {
    const image = gl.image(el);
    if (!image || (el.localName === 'video' && el.readyState < 2)) continue;
    const box = el.getBoundingClientRect();
    // Snap shared edges once. A full-bleed layer can be a fraction of a CSS
    // pixel shorter than innerHeight at 125% DPI and still fill the iframe.
    const x = Math.round((box.left * w) / width);
    const y = Math.round((box.top * h) / height);
    const right = Math.abs(box.right - width) < 1 ? w : Math.round((box.right * w) / width);
    const bottom = Math.abs(box.bottom - height) < 1 ? h : Math.round((box.bottom * h) / height);
    ctx.globalAlpha = Number(style.opacity);
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(x, y, right - x, bottom - y);
    ctx.imageSmoothingEnabled = !['pixelated', 'crisp-edges'].includes(style.imageRendering);
    ctx.drawImage(image, x, y, right - x, bottom - y);
    painted++;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = 1;
  if (options.layers && !painted) throw Error('缺少可读的画布');
  try {
    const first = options.composite && layers[0]?.el;
    const split =
      first &&
      [...document.body.querySelectorAll(':not(canvas,script,style)')].some(
        (el) =>
          !el.contains(first) &&
          first.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING &&
          visible(el),
      );
    const overlay = !options.canvasOnly && domImage(layers.length > 0, split && first);
    if (overlay) {
      const back = split && domImage(true, first, true);
      await Promise.all([overlay.decode(), back && back.decode()]);
      if (back) {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.drawImage(back, 0, 0, w, h);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.drawImage(overlay, 0, 0, w, h);
      return painted ? 'composite' : 'dom';
    }
  } catch {
    if (painted) return 'canvas-only';
  } finally {
    ctx.globalCompositeOperation = 'destination-over';
    for (const color of colors) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  if (!painted) throw Error('无法读取画面');
  return 'canvas';
}
