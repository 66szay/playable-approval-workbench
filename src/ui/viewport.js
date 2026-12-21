// A fractional physical edge makes a full-screen canvas stretch by a
// fraction of a pixel. Use whole device pixels on both axes for presets.
export function presetSize(maxWidth, maxHeight, portrait, dpr) {
  let step = 1;
  for (let n = 1; n <= Math.min(10, maxWidth, maxHeight); n++) {
    if (Math.abs(n * dpr - Math.round(n * dpr)) < 0.0001) {
      step = n;
      break;
    }
  }
  const ratio = portrait ? 9 / 16 : 16 / 9;
  const w = Math.floor(maxWidth / step);
  const h = Math.floor(maxHeight / step);
  return {
    width: Math.max(1, Math.min(w, Math.round(h * ratio))) * step,
    height: Math.max(1, Math.min(h, Math.round(w / ratio))) * step,
  };
}

// The timeline and the running game share a single magnification control.
// Changing it must never resize the game's logical viewport.
export function previewScale(well, width, height, limit = 1) {
  const button = document.getElementById('viewport-native');
  const fit = Math.min(limit, Math.max(1, well.offsetWidth) / width, Math.max(1, well.offsetHeight) / height);
  const native = button.getAttribute('aria-pressed') === 'true';
  button.disabled = !native && fit === 1;
  const scroll = native && fit < 1;
  if (!scroll && well.hasAttribute('data-native-size')) well.scrollTo(0, 0);
  well.toggleAttribute('data-native-size', scroll);
  const scale = native ? 1 : fit;
  document.getElementById('viewport-scale').textContent = Math.round(scale * 1000) / 10 + '%';
  // Round the origin in screen space. Otherwise the two edges of a custom
  // iframe can round in opposite directions, changing its innerWidth by 1.
  const rect = well.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const center = (start, gap) => Math.max(0, Math.round((start + gap / 2) * dpr) / dpr - start);
  well.style.setProperty('--preview-left', center(rect.left, well.clientWidth - width * scale) + 'px');
  well.style.setProperty('--preview-top', center(rect.top, well.clientHeight - height * scale) + 'px');
  return scale;
}

export const createReviewViewport = function (onResolutionChange) {
  const $ = (id) => document.getElementById(id);
  const well = $('stage-well'),
    preview = $('viewport-preview'),
    frame = $('frame-wrap');
  const mode = $('aspect-ratio'),
    form = $('viewport-size');
  const widthInput = $('viewport-width'),
    heightInput = $('viewport-height');
  const maxDimension = Number(widthInput.max);
  let custom = null,
    current = null,
    drag = null,
    zoomLimit = 1;
  let lastWellWidth = 0,
    lastWellHeight = 0;

  function fillFields() {
    widthInput.value = String(custom.width);
    heightInput.value = String(custom.height);
  }
  function render() {
    const wellWidth = Math.max(1, well.offsetWidth),
      wellHeight = Math.max(1, well.offsetHeight);
    if (!drag && (lastWellWidth !== wellWidth || lastWellHeight !== wellHeight)) zoomLimit = 1;
    lastWellWidth = wellWidth;
    lastWellHeight = wellHeight;
    let width = wellWidth,
      height = wellHeight,
      scale = 1;
    form.hidden = mode.value !== 'custom';
    if (mode.value === 'custom') {
      if (!custom) {
        custom = {
          width: Math.min(maxDimension, current?.width || wellWidth),
          height: Math.min(maxDimension, current?.height || wellHeight),
        };
        fillFields();
      }
      ({ width, height } = custom);
    } else if (mode.value !== 'fit') {
      ({ width, height } = presetSize(
        Math.max(1, wellWidth - 16),
        Math.max(1, wellHeight - 16),
        mode.value === 'portrait',
        window.devicePixelRatio || 1,
      ));
    }
    scale = document.body.hasAttribute('data-replay')
      ? (current?.scale ?? 1)
      : previewScale(well, width, height, zoomLimit);
    const changed = !current || current.width !== width || current.height !== height;
    current = { width, height, scale };
    // The sandbox and its editor overlays share logical pixels. Only their enclosing
    // preview is scaled, so the imported game receives the requested innerWidth/innerHeight.
    frame.style.width = width + 'px';
    frame.style.height = height + 'px';
    frame.style.transform = scale === 1 ? 'none' : 'scale(' + scale + ')';
    preview.style.width = width * scale + 'px';
    preview.style.height = height * scale + 'px';
    if (changed) onResolutionChange();
  }
  const nativeButton = $('viewport-native');
  nativeButton.addEventListener('click', () => {
    const wasNative = nativeButton.getAttribute('aria-pressed') === 'true';
    nativeButton.setAttribute('aria-pressed', String(!wasNative));
    render();
    well.dispatchEvent(new Event('preview-scale'));
  });
  well.addEventListener('preview-live', render);
  function watchDensity() {
    const query = matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)');
    query.addEventListener(
      'change',
      () => {
        watchDensity();
        render();
      },
      { once: true },
    );
  }
  watchDensity();
  function applyFields() {
    if (!form.reportValidity()) return;
    custom = { width: widthInput.valueAsNumber, height: heightInput.valueAsNumber };
    zoomLimit = 1;
    render();
  }
  // Commit on blur or Enter so intermediate keystrokes do not repeatedly resize a live game.
  form.addEventListener('change', applyFields);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    applyFields();
  });
  for (const input of [widthInput, heightInput]) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        applyFields();
      }
    });
  }
  mode.addEventListener('change', () => {
    zoomLimit = 1;
    if (custom) fillFields();
    render();
  });

  function finish() {
    if (!drag) return;
    const { handle, id } = drag;
    drag = null;
    delete handle.dataset.active;
    delete document.body.dataset.canvasResize;
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
  }
  function move(event) {
    if (drag?.id !== event.pointerId) return;
    const { edge, x, y, width, height, scale } = drag;
    const dx = event.clientX - x,
      dy = event.clientY - y;
    if (!drag.started && Math.hypot(dx, dy) < 2) return;
    drag.started = true;
    // The preview stays centered, so a moving edge changes the full extent by twice its travel.
    function dimension(start, delta, limit) {
      const max = Math.min(maxDimension, Math.max(1, Math.floor(limit / scale)));
      return Math.min(max, Math.max(1, Math.round(start + (2 * delta) / scale)));
    }
    custom = {
      width: edge.includes('e')
        ? dimension(width, dx, well.clientWidth)
        : edge.includes('w')
          ? dimension(width, -dx, well.clientWidth)
          : width,
      height: edge.includes('s')
        ? dimension(height, dy, well.clientHeight)
        : edge.includes('n')
          ? dimension(height, -dy, well.clientHeight)
          : height,
    };
    mode.value = 'custom';
    zoomLimit = scale;
    fillFields();
    render();
  }
  const edgeNames = {
    n: '上边',
    s: '下边',
    w: '左边',
    e: '右边',
    nw: '左上角',
    ne: '右上角',
    sw: '左下角',
    se: '右下角',
  };
  for (const [edge, name] of Object.entries(edgeNames)) {
    const handle = document.createElement('span');
    handle.className = 'viewport-handle';
    handle.dataset.edge = edge;
    handle.title = '拖动画布' + name + '调整尺寸';
    handle.addEventListener('pointerdown', (event) => {
      if (drag || !current || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      drag = { handle, edge, id: event.pointerId, x: event.clientX, y: event.clientY, ...current };
      handle.dataset.active = '';
      document.body.dataset.canvasResize = edge;
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', (event) => {
      if (drag?.id !== event.pointerId) return;
      move(event);
      finish();
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, (event) => {
        if (drag?.id === event.pointerId) finish();
      });
    }
    $('viewport-handles').append(handle);
  }
  window.addEventListener('blur', finish);
  // Only change the logical resolution when the recorded viewport differs.
  // Scaling the preview alone cannot restore a game's layout or hit targets.
  function match({ width, height }) {
    if (current.width === width && current.height === height) return;
    const saved = { custom, mode: mode.value, zoomLimit };
    mode.value = 'custom';
    custom = { width, height };
    zoomLimit = 1;
    fillFields();
    render();
    return () => {
      custom = saved.custom;
      mode.value = saved.mode;
      zoomLimit = saved.zoomLimit;
      if (custom) fillFields();
      render();
    };
  }
  return { render, match };
};
