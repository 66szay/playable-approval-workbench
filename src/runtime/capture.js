import { attachment, pictureSize } from './picture.js';
import { visibleOverlays } from './embedded-overlays.js';
import { liveLayer, paintRecording, visible } from './recording-surface.js';

// The recording painter copies a non-executable visual tree and inlines it
// as a static SVG image. Only the rasterized viewport leaves the sandbox.
async function captureViewport(viewport, main, overlays) {
  const { width, height } = viewport;
  if (!document.body || !width || !height || scrollX || scrollY) throw Error('视口不可用');
  const copy = document.createElement('canvas');
  Object.assign(copy, pictureSize(width, height, Math.max(1, window.devicePixelRatio || 1)));
  const source = { flush() {}, image: liveLayer };
  const surface = await paintRecording(copy.getContext('2d'), source, width, height, {
    composite: true,
    attachment: true,
    overlays,
  });
  if (surface === 'canvas-only' && !main) throw Error('没有可读取的页面内容');
  return { ...attachment(copy), surface };
}

// Attach a bounded canvas image to a note. Read WebGL inside the render event,
// before the browser discards the back buffer. The host draws the selection UI.
let cameraCapture;
export function setCameraCapture(callback) {
  cameraCapture = callback;
}

(() => {
  const nativeTimeout = window.setTimeout.bind(window);
  const session = window.__reviewSession;
  window.addEventListener(
    'message',
    (event) => {
      const message = event.data;
      if (
        !event.isTrusted ||
        event.source !== parent ||
        message?.channel !== 'playable-review-v1' ||
        message.session !== session ||
        message.type !== 'capture'
      )
        return;
      event.stopImmediatePropagation();
      const requestId = message.payload?.requestId;
      if (typeof requestId !== 'string' && typeof requestId !== 'number') return;
      let done = false;
      const viewport = { width: innerWidth, height: innerHeight };
      function reply(image = null, width = 0, height = 0, canvasRect = null, surface = 'canvas') {
        if (done) return;
        done = true;
        parent.postMessage(
          {
            channel: message.channel,
            session,
            type: 'capture',
            payload: {
              requestId,
              image,
              width,
              height,
              canvasRect,
              viewport,
              surface,
            },
          },
          '*',
        );
      }
      const cc = window.cc;
      // Ignore hidden/off-screen auxiliary canvases in multi-canvas games.
      const candidates = Array.from(document.querySelectorAll('canvas'), (canvas) => {
        const box = canvas.getBoundingClientRect();
        const area =
          Math.max(0, Math.min(innerWidth, box.right) - Math.max(0, box.left)) *
          Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
        return { canvas, area: getComputedStyle(canvas).visibility === 'hidden' ? 0 : area };
      })
        .filter((item) => item.area > 0)
        .sort((a, b) => b.area - a.area);
      // In DOM playables a canvas can be just a coin effect or a portrait.
      // Smaller canvases need the surrounding DOM to make sense.
      const main = candidates.find((item) => item.area >= innerWidth * innerHeight * 0.5);
      let camera;
      try {
        camera = cameraCapture?.();
      } catch {
        return reply();
      }
      const canvas = camera?.canvas || cc?.game?.canvas || main?.canvas;
      const overlays = visibleOverlays(visible);
      function captureLayers() {
        captureViewport(viewport, main, overlays).then(
          (shot) => reply(shot.image, shot.width, shot.height, null, shot.surface),
          () => reply(),
        );
      }
      if (!camera && !cc?.game?.canvas && (!main || candidates.length > 1 || hasOverlay()))
        return captureLayers();
      function hasOverlay() {
        return [...document.body.querySelectorAll(':not(canvas,script,style)')].some(
          (node) => !node.contains(canvas) && visible(node),
        );
      }
      if (!canvas?.width || !canvas.height) return reply();
      let drawn = false;
      function capture() {
        if (done) return;
        drawn = true;
        // Capture the WebGL base in the draw callback even for an overlay.
        // Its back buffer may be gone by the time the child's pixels arrive.
        if (overlays.length) return captureLayers();
        try {
          const copy = document.createElement('canvas');
          Object.assign(copy, pictureSize(canvas.width, canvas.height));
          const ctx = copy.getContext('2d');
          const layer = camera || cc?.game?.canvas ? canvas : liveLayer(canvas);
          ctx.drawImage(layer, 0, 0, copy.width, copy.height);
          if (camera?.hud) ctx.drawImage(camera.hud, 0, 0, copy.width, copy.height);
          // A discarded transparent framebuffer would export as a misleading black JPEG.
          const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
          if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) return reply();
          const { left, top, width, height } = canvas.getBoundingClientRect();
          const shot = attachment(copy);
          reply(shot.image, shot.width, shot.height, {
            x: left,
            y: top,
            w: width,
            h: height,
          });
        } catch {
          reply();
        } // A cross-origin, tainted canvas still permits a text note.
      }
      const afterDraw = cc?.Director?.EVENT_AFTER_DRAW;
      if (afterDraw && cc.director && window.reviewCocos?.ready()) {
        cc.director.once(afterDraw, capture);
        window.reviewCocos.redraw?.();
        nativeTimeout(() => {
          if (!done && !drawn) {
            cc.director.off(afterDraw, capture);
            reply();
          }
        }, 2000);
      } else {
        capture();
      }
    },
    true,
  );
})();
