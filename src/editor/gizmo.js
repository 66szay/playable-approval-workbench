/* Scene handles in iframe CSS pixels. All changed vectors use the inspector's local units. */

'use strict';
const ns = 'http://www.w3.org/2000/svg';
const names = ['x', 'y', 'z'];
const titles = { move: '移动', rotate: '旋转', scale: '缩放' };
const fields = { move: 'position', rotate: 'rotation', scale: 'scale' };
const length = (p) => Math.hypot(...p);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const det = (a, b) => a[0] * b[1] - a[1] * b[0];
const mul = (p, k) => [p[0] * k, p[1] * k];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clean = (n) => Math.round(n * 1e6) / 1e6;
const pair = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const svg = (tag, attrs = {}, text) => {
  const el = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  if (text !== undefined) el.textContent = text;
  return el;
};

function mount(frameWrap, callbacks = {}) {
  const layer = svg('svg', { class: 'rv-gizmo', role: 'group', 'aria-label': '对象变换手柄', tabindex: -1 });
  const shield = svg('rect', { class: 'rv-drag-shield', x: 0, y: 0, width: '100%', height: '100%' });
  const drawing = svg('g');
  layer.append(shield, drawing);
  frameWrap.append(layer);
  let state = {},
    drag = null,
    shapes = new Map(),
    queued = 0;
  let pivot = [0, 0],
    radius = 0;

  function handle(id, geometry) {
    const label = titles[state.tool] + ' · ' + (id === 'uniform' ? '等比' : id.toUpperCase());
    const group = svg('g', {
      class: 'rv-handle',
      'data-axis': id,
      'data-tool': state.tool,
      'aria-label': label,
    });
    group.append(svg('title', {}, label));
    if (drag?.axis === id) group.classList.add('is-dragging');
    drawing.append(group);
    shapes.set(id, geometry);
    return group;
  }
  function line(group, a, b, cls) {
    group.append(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: cls }));
  }
  function letters(group, p, name) {
    group.append(svg('text', { x: p[0], y: p[1], class: 'rv-letter' }, name.toUpperCase()));
  }
  function drawAxes(geometry) {
    const directions = state.tool === 'move' ? geometry.moveAxes : geometry.scaleAxes;
    if (!directions || !directions.every(pair)) return;
    const lens = directions.map(length),
      longest = Math.max(...lens);
    const present = names.map((name, i) => lens[i] > Math.max(1e-5, longest * 0.006));
    for (let i = 0; i < 3; i++) {
      if (!present[i]) continue;
      const dir = mul(directions[i], 1 / lens[i]),
        side = [-dir[1], dir[0]];
      const tip = add(pivot, mul(dir, radius));
      const group = handle(names[i], { i, dir, vector: directions[i], reach: radius });
      line(group, add(pivot, mul(dir, 7)), tip, 'rv-axis-halo');
      line(group, add(pivot, mul(dir, 7)), tip, 'rv-axis-line');
      line(group, add(pivot, mul(dir, radius * 0.35)), tip, 'rv-hit-line');
      if (state.tool === 'move') {
        const base = add(tip, mul(dir, -10));
        group.append(
          svg('polygon', {
            class: 'rv-tip',
            points: [tip, add(base, mul(side, 4)), add(base, mul(side, -4))]
              .map((p) => p.join(','))
              .join(' '),
          }),
        );
      } else
        group.append(
          svg('rect', { class: 'rv-tip', x: tip[0] - 4, y: tip[1] - 4, width: 8, height: 8, rx: 1 }),
        );
      const tag = add(tip, mul(dir, 9));
      group.append(svg('circle', { class: 'rv-hit-area', cx: tip[0], cy: tip[1], r: 10 }));
      letters(group, tag, names[i]);
    }
    let best = null;
    if (state.tool === 'move') {
      for (const [a, b] of [
        [0, 1],
        [0, 2],
        [1, 2],
      ]) {
        if (!present[a] || !present[b]) continue;
        const cross = Math.abs(det(directions[a], directions[b])) / (lens[a] * lens[b]);
        if (cross > 0.18 && (!best || cross > best.cross + 0.065)) best = { a, b, cross };
      }
    }
    if (!best && state.tool === 'move') {
      drawing.append(svg('circle', { cx: pivot[0], cy: pivot[1], r: 3, class: 'rv-origin-dot' }));
      return;
    }
    const id = best ? names[best.a] + names[best.b] : 'uniform';
    const center = handle(
      id,
      best ? { a: best.a, b: best.b, u: directions[best.a], v: directions[best.b] } : { reach: radius },
    );
    center.append(svg('circle', { cx: pivot[0], cy: pivot[1], r: 10, class: 'rv-hit-area' }));
    center.append(
      svg('rect', { x: pivot[0] - 4.5, y: pivot[1] - 4.5, width: 9, height: 9, rx: 1, class: 'rv-center' }),
    );
  }

  function drawRings(geometry) {
    (geometry.rotationRings || []).forEach((basis, i) => {
      if (!Array.isArray(basis) || !basis.every(pair)) return;
      const [u, v] = basis;
      // The two projected basis vectors are the ellipse's columns. The singular
      // values give its screen radius and whether the view is effectively edge-on.
      const uu = dot(u, u),
        vv = dot(v, v),
        uv = dot(u, v);
      const major = Math.sqrt((uu + vv + Math.hypot(uu - vv, 2 * uv)) / 2);
      if (major < 1e-5 || Math.abs(det(u, v)) / (major * major) < 0.105) return;
      const size = ((radius - 2) * (0.77 + i * 0.115)) / major;
      const a = mul(u, size),
        b = mul(v, size);
      const at = (t) => add(pivot, add(mul(a, Math.cos(t)), mul(b, Math.sin(t))));
      const points = [];
      for (let j = 0; j <= 64; j++)
        points.push(
          at((j * Math.PI) / 32)
            .map(clean)
            .join(','),
        );
      const path = 'M' + points.join(' L') + ' Z';
      const group = handle(names[i], { i, u: a, v: b });
      for (const cls of ['rv-axis-halo', 'rv-ring', 'rv-hit-ring'])
        group.append(svg('path', { d: path, class: cls }));
      for (const t of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const p = at(t);
        group.append(svg('circle', { cx: p[0], cy: p[1], r: 1.65, class: 'rv-tick' }));
      }
      const marker = at([-0.74, 2.53, -0.91][i]);
      letters(group, marker, names[i]);
    });
    drawing.append(svg('circle', { cx: pivot[0], cy: pivot[1], r: 2.4, class: 'rv-origin-dot' }));
  }

  function render() {
    const g = state.node?.gizmo,
      w = frameWrap.clientWidth,
      h = frameWrap.clientHeight;
    // Keep the pointerdown target connected throughout the gesture. Inspection
    // messages can arrive before pointerdown even finishes bubbling.
    if (drag) {
      if (drag.tool === 'move' && pair(g?.origin)) {
        const delta = subtract(g.origin, drag.node.gizmo.origin);
        const margin = radius + 13;
        const x = clamp(drag.pivot[0] + delta[0], Math.min(margin, w / 2), Math.max(w - margin, w / 2));
        const y = clamp(drag.pivot[1] + delta[1], Math.min(margin, h / 2), Math.max(h - margin, h / 2));
        drawing.setAttribute(
          'transform',
          'translate(' + (x - drag.pivot[0]) + ' ' + (y - drag.pivot[1]) + ')',
        );
      }
      return;
    }
    shapes = new Map();
    drawing.replaceChildren();
    drawing.removeAttribute('transform');
    if (
      !state.enabled ||
      !titles[state.tool] ||
      !g ||
      !pair(g.origin) ||
      w < 35 ||
      h < 35 ||
      state.node.visible === false ||
      state.node.effectiveVisible === false ||
      state.node.active === false
    )
      return;
    const outside = g.origin[0] < 0 || g.origin[0] > w || g.origin[1] < 0 || g.origin[1] > h;
    if (outside && !state.node.bounds) return;
    radius = clamp(Math.min(w, h) * 0.2, 16, 57);
    const mx = Math.min(w / 2, radius + 13),
      my = Math.min(h / 2, radius + 13);
    pivot = [clamp(g.origin[0], mx, w - mx), clamp(g.origin[1], my, h - my)];
    if (length(subtract(pivot, g.origin)) > 2) line(drawing, g.origin, pivot, 'rv-pivot-link');
    if (state.tool === 'rotate') drawRings(g);
    else drawAxes(g);
  }
  function point(event) {
    const rect = layer.getBoundingClientRect();
    return [
      ((event.clientX - rect.left) * frameWrap.clientWidth) / rect.width,
      ((event.clientY - rect.top) * frameWrap.clientHeight) / rect.height,
    ];
  }
  function angle(p, g) {
    // Invert the projected ellipse to get its circular parameter, including its handedness.
    const d = det(g.u, g.v);
    return Math.atan2(det(g.u, p) / d, det(p, g.v) / d);
  }
  function start(event) {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    const target = event.target.closest('[data-axis]');
    const axis = target?.dataset.axis,
      shape = shapes.get(axis);
    if (!shape) return;
    event.preventDefault();
    event.stopPropagation();
    const pos = point(event),
      node = state.node,
      tool = state.tool;
    const startNode = structuredClone(node);
    const gesture = {
      id: event.pointerId,
      node: startNode,
      tool,
      axis,
      shape,
      pos,
      pivot: pivot.slice(),
      angle: tool === 'rotate' ? angle(subtract(pos, pivot), shape) : 0,
      turn: 0,
      patch: null,
      field: fields[tool],
    };
    drag = gesture;
    frameWrap.classList.add('rv-dragging');
    layer.classList.add('rv-active');
    target.classList.add('is-dragging');
    // Use a stable HTML capture owner, including when the sandbox previously
    // had focus or the pointer crosses the edge of its SVG handle.
    frameWrap.setPointerCapture(event.pointerId);
    layer.focus({ preventScroll: true });
    if (callbacks.onBegin?.(startNode, tool, axis) === false) finish(false, false);
  }
  function calculate(event) {
    const { node, tool, shape, field } = drag;
    const pos = point(event),
      delta = subtract(pos, drag.pos),
      values = node[field].slice();
    if (!drag.moved && length(delta) < 1.8) return;
    drag.moved = true;
    if (tool === 'move') {
      if (shape.u) {
        const denom = det(shape.u, shape.v);
        values[shape.a] += det(delta, shape.v) / denom;
        values[shape.b] += det(shape.u, delta) / denom;
      } else values[shape.i] += dot(delta, shape.dir) / length(shape.vector);
    } else if (tool === 'scale') {
      if (drag.axis === 'uniform') {
        const factor = Math.exp(clamp((delta[0] - delta[1]) / (shape.reach * 1.8), -10, 10));
        for (let i = 0; i < 3; i++) values[i] *= factor;
      } else {
        const change = dot(delta, shape.dir) / shape.reach;
        values[shape.i] += (values[shape.i] || 1) * change;
      }
    } else {
      const relative = subtract(pos, drag.pivot);
      if (length(relative) < 3) return;
      const next = angle(relative, shape);
      const step = next - drag.angle;
      drag.turn += Math.atan2(Math.sin(step), Math.cos(step));
      drag.angle = next;
      values[shape.i] += (drag.turn * 180) / Math.PI;
    }
    if (values.every(Number.isFinite)) drag.patch = { [field]: values.map(clean) };
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      finish(true);
      return;
    }
    event.preventDefault();
    calculate(event);
    if (drag.patch && !queued)
      queued = requestAnimationFrame(() => {
        queued = 0;
        if (drag?.patch) callbacks.onPreview?.(drag.node, drag.patch);
      });
  }
  function finish(commit, notify = true) {
    if (!drag) return false;
    const gesture = drag;
    drag = null;
    if (queued) cancelAnimationFrame(queued);
    queued = 0;
    if (frameWrap.hasPointerCapture(gesture.id)) frameWrap.releasePointerCapture(gesture.id);
    frameWrap.classList.remove('rv-dragging');
    layer.classList.remove('rv-active');
    const { node, patch, field } = gesture;
    if (notify) {
      if (commit && patch && patch[field].some((v, i) => Math.abs(v - node[field][i]) > 0.000001))
        callbacks.onCommit?.(node, patch);
      else callbacks.onCancel?.(node);
    }
    render();
    return true;
  }
  layer.addEventListener('pointerdown', start);
  window.addEventListener('pointermove', move, true);
  window.addEventListener(
    'pointerup',
    (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      event.preventDefault();
      calculate(event);
      finish(true);
    },
    true,
  );
  window.addEventListener(
    'pointercancel',
    (event) => {
      if (drag?.id === event.pointerId) finish(false);
    },
    true,
  );
  frameWrap.addEventListener('lostpointercapture', (event) => {
    if (
      event.target === frameWrap &&
      drag?.id === event.pointerId &&
      !frameWrap.hasPointerCapture(event.pointerId)
    )
      finish(false);
  });
  window.addEventListener('blur', () => finish(false));
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && finish(false)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  new ResizeObserver(render).observe(frameWrap);
  return {
    update(next) {
      if (drag && (!next.enabled || drag.node.id !== next.node?.id || drag.tool !== next.tool)) finish(false);
      state = next;
      render();
    },
    cancel: () => finish(false),
    get dragging() {
      return !!drag;
    },
  };
}

export const reviewGizmo = { mount };
