import { attachment, pictureSize } from '../runtime/picture.js';

// The overlay has exactly the same CSS box as the iframe. A stroke is stored in
// viewport fractions so it also fits resized previews and exported screenshots.
export const reviewBrush = (() => {
  const $ = (id) => document.getElementById(id);
  const unit = (v) => Math.max(0, Math.min(1, v));
  const rounded = (v) => Math.round(v * 1e6) / 1e6;

  function paintStroke(ctx, stroke, width, height) {
    const points = stroke.points;
    if (!points.length) return;
    const thickness = stroke.width * Math.min(width, height);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = thickness;
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.beginPath();
    if (stroke.shape === 'circle') {
      // Older journals store circles as a center plus a radius in shorter-side units.
      const [x, y] = points[0];
      ctx.arc(x * width, y * height, (stroke.radius || 0) * Math.min(width, height), 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    if (stroke.shape === 'ellipse' || stroke.shape === 'rect') {
      if (points.length < 2) return;
      const [[x0, y0], [x1, y1]] = points;
      const left = Math.min(x0, x1) * width,
        top = Math.min(y0, y1) * height;
      const w = Math.abs(x1 - x0) * width,
        h = Math.abs(y1 - y0) * height;
      if (!w || !h) return;
      if (stroke.shape === 'rect') ctx.rect(left, top, w, h);
      else ctx.ellipse(left + w / 2, top + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    if (points.length === 1) {
      ctx.arc(points[0][0] * width, points[0][1] * height, thickness / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.moveTo(points[0][0] * width, points[0][1] * height);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0] * width, points[i][1] * height);
    ctx.stroke();
  }

  function paintDrawing(ctx, drawing, width, height) {
    for (const stroke of drawing.strokes) paintStroke(ctx, stroke, width, height);
  }

  function create({ enter, leave, save, change }) {
    const canvas = $('brush-layer'),
      toggle = $('brush-button');
    const color = $('brush-color'),
      size = $('brush-width'),
      shape = $('brush-shape'),
      equal = $('brush-equal');
    let active = false,
      canDraw = false,
      strokes = [],
      pointer = null,
      origin = null,
      repaintId = 0;

    function redraw() {
      repaintId = 0;
      const width = canvas.clientWidth,
        height = canvas.clientHeight;
      if (!width || !height || !active) return;
      const ratio = Math.min(3, window.devicePixelRatio || 1);
      // A custom resolution can be much larger than the displayed preview.
      const box = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(box.width * ratio)),
        h = Math.max(1, Math.round(box.height * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      paintDrawing(ctx, { strokes }, width, height);
    }
    function scheduleDraw() {
      if (!repaintId) repaintId = requestAnimationFrame(redraw);
    }
    function releasePointer() {
      const id = pointer;
      pointer = null;
      if (id !== null && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    }
    function updateActions() {
      const empty = !strokes.length;
      $('brush-undo').disabled = empty;
      $('brush-clear').disabled = empty;
      $('brush-save').disabled = empty;
    }
    function clear() {
      releasePointer();
      strokes = [];
      origin = null;
      updateActions();
      scheduleDraw();
    }
    function setActive(value) {
      active = value;
      toggle.setAttribute('aria-pressed', String(value));
      canvas.hidden = !value;
      if (value) scheduleDraw();
      else clear();
    }
    function changed() {
      updateActions();
      scheduleDraw();
      change();
    }
    function undoStroke() {
      if (!strokes.length) return false;
      releasePointer();
      strokes.pop();
      changed();
      return true;
    }
    function point(event, box) {
      return [
        rounded(unit((event.clientX - box.left) / box.width)),
        rounded(unit((event.clientY - box.top) / box.height)),
      ];
    }
    function sample(event, always = false) {
      const box = canvas.getBoundingClientRect(),
        stroke = strokes.at(-1);
      if (!stroke || !box.width || !box.height) return;
      const p = point(event, box),
        prev = stroke.points.at(-1);
      const width = canvas.clientWidth,
        height = canvas.clientHeight;
      if (stroke.shape !== 'freehand') {
        if (!prev) {
          stroke.points.push(p);
          return;
        }
        if (equal.checked || event.shiftKey) {
          const [x, y] = stroke.points[0];
          const dx = (p[0] - x) * width,
            dy = (p[1] - y) * height;
          const xSign = Math.sign(dx) || (x < 1 ? 1 : -1),
            ySign = Math.sign(dy) || (y < 1 ? 1 : -1);
          // Limit both sides together at the edge of the viewport.
          const side = Math.min(
            Math.max(Math.abs(dx), Math.abs(dy)),
            (xSign < 0 ? x : 1 - x) * width,
            (ySign < 0 ? y : 1 - y) * height,
          );
          p[0] = rounded(x + (xSign * side) / width);
          p[1] = rounded(y + (ySign * side) / height);
        }
        stroke.points[1] = p;
        return;
      }
      const delta = prev ? Math.hypot((prev[0] - p[0]) * width, (prev[1] - p[1]) * height) : Infinity;
      if (delta && (always || delta >= 0.75)) stroke.points.push(p);
    }
    toggle.addEventListener('click', () => {
      if (active) {
        leave();
        return;
      }
      setActive(true);
      enter();
      change();
    });
    shape.addEventListener('change', () => {
      $('brush-proportions').hidden = shape.value === 'freehand';
    });
    canvas.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!active || !canDraw || pointer !== null || !event.isPrimary || event.button !== 0) return;
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (!strokes.length) origin = { width: canvas.clientWidth, height: canvas.clientHeight };
      strokes.push({
        shape: shape.value === 'circle' ? 'ellipse' : shape.value,
        color: color.value,
        width: rounded(Number(size.value) / Math.min(canvas.clientWidth, canvas.clientHeight)),
        points: [],
      });
      pointer = event.pointerId;
      canvas.setPointerCapture(pointer);
      sample(event, true);
      changed();
    });
    canvas.addEventListener('pointermove', (event) => {
      if (event.pointerId !== pointer) return;
      event.preventDefault();
      event.stopPropagation();
      const coalesced = event.getCoalescedEvents?.() || [];
      for (const sampleEvent of coalesced) sample(sampleEvent);
      sample(event);
      scheduleDraw();
    });
    canvas.addEventListener('pointerup', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.pointerId === pointer) {
        sample(event, true);
        releasePointer();
        const last = strokes.at(-1);
        if (last.shape !== 'freehand') {
          const [start, end] = last.points;
          if (!end || start[0] === end[0] || start[1] === end[1]) strokes.pop();
        }
        changed();
      }
    });
    canvas.addEventListener('pointercancel', (event) => {
      if (event.pointerId === pointer) {
        releasePointer();
        strokes.pop();
        changed();
      }
    });
    canvas.addEventListener('lostpointercapture', (event) => {
      if (event.pointerId === pointer) {
        pointer = null;
        strokes.pop();
        changed();
      }
    });
    for (const type of ['click', 'dblclick', 'contextmenu', 'wheel'])
      canvas.addEventListener(
        type,
        (event) => {
          event.preventDefault();
          event.stopPropagation();
        },
        { passive: false },
      );
    $('brush-undo').addEventListener('click', undoStroke);
    $('brush-clear').addEventListener('click', () => {
      clear();
      changed();
    });
    $('brush-save').addEventListener('click', save);
    const observer = new ResizeObserver(scheduleDraw);
    observer.observe(canvas);
    observer.observe($('viewport-preview'));
    return {
      get active() {
        return active;
      },
      get hasInk() {
        return !!strokes.length;
      },
      sync(available, paused, picking) {
        toggle.disabled = !available;
        canDraw = available && paused && !picking;
        canvas.style.cursor = canDraw ? 'crosshair' : 'wait';
      },
      snapshot() {
        if (!strokes.length) return null;
        return {
          space: 'normalized-viewport',
          widthUnit: 'fraction-of-shorter-side',
          origin: 'top-left',
          viewport: { ...origin },
          strokes: strokes.map((s) => ({ ...s, points: s.points.map((p) => p.slice()) })),
        };
      },
      clear,
      undoStroke,
      close() {
        setActive(false);
      },
    };
  }

  function sizePreview(viewport, longEdge) {
    const scale = longEdge / Math.max(1, viewport.width, viewport.height);
    return {
      width: Math.max(1, Math.round(viewport.width * scale)),
      height: Math.max(1, Math.round(viewport.height * scale)),
    };
  }
  function preview(drawing) {
    const canvas = document.createElement('canvas'),
      size = sizePreview(drawing.viewport, 360);
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.className = 'brush-preview';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '保存在批注中的画笔标记');
    paintDrawing(canvas.getContext('2d'), drawing, canvas.width, canvas.height);
    return canvas;
  }
  async function composite(capture, drawing) {
    const image = new Image();
    image.src = capture.image;
    await image.decode();
    const canvas = document.createElement('canvas'),
      viewport = capture.viewport || drawing.viewport;
    const r = capture.canvasRect || { x: 0, y: 0, w: viewport.width, h: viewport.height };
    const size = pictureSize(
      viewport.width,
      viewport.height,
      Math.max(1, capture.width / viewport.width, capture.height / viewport.height),
    );
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d'),
      sx = canvas.width / viewport.width,
      sy = canvas.height / viewport.height;
    ctx.fillStyle = '#151b1f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, r.x * sx, r.y * sy, r.w * sx, r.h * sy);
    paintDrawing(ctx, drawing, canvas.width, canvas.height);
    const shot = attachment(canvas);
    return {
      scope: 'canvas-with-viewport-ink',
      dataUrl: shot.image,
      width: shot.width,
      height: shot.height,
      viewport: { ...viewport },
      canvasRect: { ...r },
    };
  }
  return { create, preview, composite };
})();
