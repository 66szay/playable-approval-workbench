export const createReviewWorldControls = function ({ post, toggle, select, selectedId }) {
  const $ = (id) => document.getElementById(id);
  const overlay = $('world-overlay'),
    image = $('main-image');
  let active = false,
    mainId = null,
    canFocus = true,
    nav = 'orbit',
    drag = null,
    pending = null,
    raf = 0;
  const send = (action, args = {}) => post('worldCamera', { action, ...args });
  function flush() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (pending && active) send(pending.action, { dx: pending.dx, dy: pending.dy });
    pending = null;
  }
  function queue(action, dx, dy) {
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
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    for (const [a, b] of lines) {
      ctx.moveTo(...a);
      ctx.lineTo(...b);
    }
    ctx.stroke();
  }
  new ResizeObserver(drawGuides).observe($('viewport-preview'));
  function update(state) {
    active = !!state.active;
    overlay.hidden = $('world-tools').hidden = $('main-preview').hidden = !active;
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
    $('world-focus').hidden = !canFocus;
    $('edit-main-camera').title = mainId ? '编辑项目主相机 · ' + state.name : '关闭编辑器相机并恢复主视角';
    $('edit-main-camera').lastElementChild.textContent = mainId ? '编辑相机 ↗' : '返回主视角 ↗';
    if (state.image) image.src = state.image;
    image.hidden = !image.hasAttribute('src');
    lines = state.lines || [];
    drawGuides();
  }
  $('world-toggle').onclick = () => toggle(active ? 'close' : 'open');
  $('edit-main-camera').onclick = () => {
    if (mainId) select(mainId);
    else if (active) toggle('close');
  };
  $('world-reset').onclick = () => send('reset');
  $('world-focus').onclick = () => send('focus', { id: selectedId() });
  $('world-nearer').onclick = () => send('zoom', { dy: -0.22 });
  $('world-farther').onclick = () => send('zoom', { dy: 0.22 });
  const modes = [...document.querySelectorAll('[data-nav]')];
  for (const button of modes)
    button.onclick = () => {
      nav = button.dataset.nav;
      for (const b of modes) b.setAttribute('aria-pressed', String(b === button));
    };
  overlay.onpointerdown = (e) => {
    if (!active || drag || !e.isPrimary || ![0, 1, 2].includes(e.button)) return;
    e.preventDefault();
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
  overlay.onpointermove = move;
  overlay.onpointerup = (e) => {
    if (drag?.id !== e.pointerId) return;
    move(e);
    const click = !drag.moved && drag.button === 0;
    stopDrag();
    flush();
    if (click) {
      const rect = overlay.getBoundingClientRect();
      const u = (e.clientX - rect.left) / rect.width,
        v = (e.clientY - rect.top) / rect.height;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1)
        send('pick', { u, v, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey });
    }
  };
  overlay.onpointercancel = overlay.onlostpointercapture = (e) => {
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
      $('world-focus').disabled = !canFocus || selectedId() == null || busy;
      $('edit-main-camera').disabled = busy;
    },
  };
};
