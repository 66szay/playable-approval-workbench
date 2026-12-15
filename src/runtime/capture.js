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
      function reply(image = null, width = 0, height = 0, canvasRect = null) {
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
              viewport: { width: innerWidth, height: innerHeight },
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
      // Only export it as a visual reference if it occupies most of the viewport.
      const main = candidates.find((item) => item.area >= innerWidth * innerHeight * 0.5);
      let camera;
      try {
        camera = cameraCapture?.();
      } catch {
        return reply();
      }
      const canvas = camera?.canvas || cc?.game?.canvas || main?.canvas;
      if (!canvas?.width || !canvas.height) return reply();
      function capture() {
        if (done) return;
        try {
          const copy = document.createElement('canvas');
          const scale = Math.min(1, 640 / Math.max(canvas.width, canvas.height));
          copy.width = Math.max(1, Math.round(canvas.width * scale));
          copy.height = Math.max(1, Math.round(canvas.height * scale));
          const ctx = copy.getContext('2d');
          ctx.drawImage(canvas, 0, 0, copy.width, copy.height);
          if (camera?.hud) ctx.drawImage(camera.hud, 0, 0, copy.width, copy.height);
          // A discarded transparent framebuffer would export as a misleading black JPEG.
          const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
          if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) return reply();
          const { left, top, width, height } = canvas.getBoundingClientRect();
          reply(copy.toDataURL('image/jpeg', 0.72), copy.width, copy.height, {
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
          if (!done) {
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
