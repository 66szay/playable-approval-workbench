export const createReviewWorldControls = function ({
  post,
  request,
  pickPreview,
  toggle,
  select,
  selectedId,
  selectedKind,
}) {
  const $ = (id) => document.getElementById(id);
  const overlay = $('world-overlay'),
    preview = $('main-preview'),
    previewToggle = $('world-preview-toggle'),
    image = $('main-image');
  let active = false,
    mainId = null,
    canFocus = true,
    focusKind,
    nav = 'orbit',
    drag = null,
    pending = null,
    raf = 0;
  const usable = () => active && !$('world-toggle').disabled && !document.body.hasAttribute('data-replay');
  const send = (action, args = {}) => {
    if (usable()) post('worldCamera', { action, ...args });
  };
  function flush() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (pending) send(pending.action, { dx: pending.dx, dy: pending.dy });
    pending = null;
  }
  function queue(action, dx, dy) {
    pickPreview.clear();
    if (pending?.action !== action) flush();
    pending ||= { action, dx: 0, dy: 0 };
    pending.dx += dx;
    pending.dy += dy;
    if (!raf) raf = requestAnimationFrame(flush);
  }
  function stopDrag() {
    const id = drag?.id;
    drag = null;
    if (id != null && overlay.hasPointerCapture(id)) overlay.releasePointerCapture(id);
  }
  let lines = [];
  function drawGuides() {
    if (!active) return;
    const width = overlay.clientWidth,
      height = overlay.clientHeight;
    const display = overlay.getBoundingClientRect();
    if (!width || !height || !display.width || !display.height) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(display.width * dpr)),
      h = Math.max(1, Math.round(display.height * dpr));
    if (overlay.width !== w) overlay.width = w;
    if (overlay.height !== h) overlay.height = h;
    const ctx = overlay.getContext('2d');
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = '#ffe5a0';
    const unit = width / display.width;
    ctx.lineWidth = 1.5 * unit;
    ctx.setLineDash([5 * unit, 3 * unit]);
    ctx.beginPath();
    for (const [a, b] of lines) {
      ctx.moveTo(...a);
      ctx.lineTo(...b);
    }
    ctx.stroke();
  }
  new ResizeObserver(drawGuides).observe($('viewport-preview'));
  function showPreview(visible) {
    preview.hidden = !visible;
    previewToggle.setAttribute('aria-pressed', String(visible));
    previewToggle.title = visible ? '收起主视角小窗' : '显示主视角小窗';
  }
  function update(state) {
    pickPreview.clear();
    // The director may publish a new set of guides after every camera move.
    // Keep the thumbnail collapsed until the user reopens it or starts a new view.
    if (!state.active || !active) showPreview(!!state.active);
    active = !!state.active;
    overlay.hidden = $('world-tools').hidden = !active;
    $('world-toggle').setAttribute('aria-pressed', String(active));
    if (!active) {
      stopDrag();
      flush();
      mainId = null;
      lines = [];
      image.removeAttribute('src');
      return;
    }
    mainId = state.id;
    canFocus = state.focus !== false;
    focusKind = state.focusKind;
    $('world-focus').hidden = !canFocus;
    $('edit-main-camera').title = mainId ? '编辑项目主相机 · ' + state.name : '关闭编辑器相机并恢复主视角';
    $('edit-main-camera').lastElementChild.textContent = mainId ? '编辑相机 ↗' : '返回主视角 ↗';
    if (state.image) image.src = state.image;
    image.hidden = !image.hasAttribute('src');
    lines = state.lines || [];
    drawGuides();
  }
  previewToggle.onclick = () => showPreview(preview.hidden);
  $('world-toggle').onclick = () => {
    flush();
    toggle(active ? 'close' : 'open');
  };
  $('edit-main-camera').onclick = () => {
    flush();
    if (mainId) select(mainId);
    else if (active) toggle('close');
  };
  function jump(action, args) {
    // Pending wheel or pan input belongs to the previous view.
    pickPreview.clear();
    flush();
    send(action, action === 'focus' ? { id: selectedId() } : args);
  }
  $('world-reset').onclick = () => jump('reset');
  $('world-focus').onclick = () => jump('focus');
  $('world-nearer').onclick = () => jump('zoom', { dy: -0.22 });
  $('world-farther').onclick = () => jump('zoom', { dy: 0.22 });
  const modes = [...document.querySelectorAll('[data-nav]')];
  for (const button of modes)
    button.onclick = () => {
      nav = button.dataset.nav;
      for (const b of modes) b.setAttribute('aria-pressed', String(b === button));
    };
  overlay.onpointerdown = (e) => {
    pickPreview.clear();
    if (!usable() || drag || !e.isPrimary || ![0, 1, 2].includes(e.button)) return;
    e.preventDefault();
    overlay.focus({ preventScroll: true });
    drag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      moved: false,
      button: e.button,
      threshold: e.pointerType === 'touch' ? 8 : 4,
      action: e.shiftKey || e.button !== 0 ? 'pan' : nav,
    };
    overlay.setPointerCapture(e.pointerId);
  };
  // Scope navigation to the focused canvas. Keep the timeline, number fields,
  // splitters, text editor and global pause shortcut on their own key maps.
  const pan = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  overlay.onkeydown = (e) => {
    if (
      !usable() ||
      drag ||
      e.defaultPrevented ||
      e.isComposing ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      !$('brush-layer').hidden
    )
      return;
    const direction = pan[e.key];
    if (direction) {
      const step = e.shiftKey ? 0.09 : 0.035;
      queue('pan', direction[0] * step, direction[1] * step);
    } else if (e.key === '0' && !e.repeat) jump('reset');
    else if (e.code === 'KeyF' && !e.repeat && !$('world-focus').disabled) jump('focus');
    else if (e.key === '+' || e.key === '=') queue('zoom', 0, -0.12);
    else if (e.key === '-') queue('zoom', 0, 0.12);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  function move(e) {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < drag.threshold) return;
    drag.moved = true;
    const h = Math.max(1, overlay.getBoundingClientRect().height);
    if (dx || dy) queue(drag.action, dx / h, dy / h);
    drag.x = e.clientX;
    drag.y = e.clientY;
  }
  function pointAt(e) {
    const rect = overlay.getBoundingClientRect();
    const u = (e.clientX - rect.left) / rect.width,
      v = (e.clientY - rect.top) / rect.height;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return { u, v };
  }
  overlay.onpointermove = (e) => {
    if (drag) return move(e);
    const point = pointAt(e);
    if (!point || !usable() || e.buttons || e.pointerType !== 'mouse' || !$('brush-layer').hidden)
      return pickPreview.clear();
    pickPreview.query(() => request('worldCamera', { action: 'hover', ...point, altKey: e.altKey }));
  };
  overlay.onpointerleave = pickPreview.clear;
  overlay.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    const click = !drag.moved && drag.button === 0;
    stopDrag();
    flush();
    if (click) {
      const point = pointAt(e);
      if (point)
        send('pick', { ...point, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey });
    }
  };
  overlay.onpointercancel = overlay.onlostpointercapture = (e) => {
    pickPreview.clear();
    if (drag?.id === e.pointerId) {
      stopDrag();
      flush();
    }
  };
  overlay.oncontextmenu = (e) => e.preventDefault();
  overlay.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      queue(
        'zoom',
        0,
        e.deltaY *
          (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? overlay.getBoundingClientRect().height : 1) *
          0.0015,
      );
    },
    { passive: false },
  );
  return {
    update,
    sync(enabled, busy) {
      $('world-toggle').disabled = !enabled || busy;
      $('world-toggle').title = enabled ? '切换独立观察视角' : '需要可重绘的 HTML 3D 或 Cocos 相机';
      overlay.style.pointerEvents = busy ? 'none' : '';
      $('world-tools').inert = busy;
      const needsModel = focusKind && selectedKind() !== focusKind;
      $('world-focus').disabled = !canFocus || needsModel || selectedId() == null || busy;
      $('world-focus').title = needsModel ? '请先选中场景中的模型' : '聚焦主选对象 · 视口内按 F';
      $('edit-main-camera').disabled = busy;
    },
  };
};
