import './chrome.js';

(() => {
  const main = document.querySelector('main');
  const workspace = document.querySelector('.workspace');
  const dividers = [...main.querySelectorAll('[data-split]')];
  const stacked = matchMedia('(max-width:860px)');
  const lite = window.reviewPackage.edition === 'lite';
  const storageKey = lite ? 'playable-review-lite-sizes-v1' : 'playable-review-panel-sizes-v1';
  let preferences = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) preferences = saved;
  } catch {}

  const clamp = (value, min, max) => Math.round(Math.max(min, Math.min(max, value)));
  const preferred = (key, fallback) => (Number.isFinite(preferences[key]) ? preferences[key] : fallback);
  function bounds(key, min, max, fallback) {
    const requested = preferred(key, fallback);
    return { key, min, max, requested, value: clamp(requested, min, max) };
  }
  let panels = {},
    gesture = null;
  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(preferences));
    } catch {}
  }
  function describe(element, size, label, id, orientation, direction) {
    panels[element.dataset.split] = { ...size, orientation, direction };
    element.setAttribute('aria-controls', id);
    element.setAttribute('aria-label', '调整' + label);
    element.setAttribute('aria-orientation', orientation);
    element.setAttribute('aria-valuemin', size.min);
    element.setAttribute('aria-valuemax', size.max);
    element.setAttribute('aria-valuenow', size.value);
    element.setAttribute('aria-valuetext', size.value + ' 像素');
    element.title = '拖动调整' + label + '，方向键微调，双击恢复默认尺寸';
    main.style.setProperty('--' + size.key, size.value + 'px');
  }
  function render() {
    const [first, second, last] = dividers;
    const height = window.innerHeight;
    if (lite) {
      const width = workspace.clientWidth;
      if (stacked.matches) {
        describe(
          first,
          bounds('stage-height', 305, Math.max(680, height), height * 0.57),
          '试玩视口高度',
          'stage-panel',
          'horizontal',
          1,
        );
      } else {
        describe(
          first,
          bounds('inspector-width', 290, width - 345, clamp(width * 0.3, 345, 490)),
          '编辑区宽度',
          'inspector-panel',
          'vertical',
          -1,
        );
      }
      return;
    }
    if (stacked.matches) {
      const stage = bounds('stage-height', 320, Math.max(680, height), height * 0.64);
      const tree = bounds('tree-height', 150, Math.max(480, height), 245);
      const pairHeight = clamp(height * 0.93, 670, 900);
      const inspector = bounds('inspector-height', 205, pairHeight - 266, pairHeight - 340);
      describe(first, stage, '试玩视口高度', 'stage-panel', 'horizontal', 1);
      describe(second, tree, '对象层级高度', 'hierarchy-panel', 'horizontal', 1);
      describe(last, inspector, '检查器高度', 'inspector-panel', 'horizontal', 1);
      main.style.setProperty('--journal-height', pairHeight - inspector.value + 'px');
      return;
    }
    const width = workspace.clientWidth;
    const sideBudget = width - first.offsetWidth - second.offsetWidth - 295;
    const collab = document.body.dataset.workspace === 'codex';
    const inspector = collab
      ? bounds('codex-width', 284, sideBudget - 155, clamp(width * 0.29, 330, 490))
      : bounds('inspector-width', 220, sideBudget - 155, clamp(width * 0.23, 245, 360));
    const tree = bounds('tree-width', 155, sideBudget - inspector.value, clamp(width * 0.18, 180, 282));
    inspector.max = sideBudget - tree.value;
    describe(first, tree, '对象层级宽度', 'hierarchy-panel', 'vertical', 1);
    describe(second, inspector, '检查器宽度', 'inspector-panel', 'vertical', -1);
    const mainStyle = getComputedStyle(main);
    const contentHeight =
      main.clientHeight - parseFloat(mainStyle.paddingTop) - parseFloat(mainStyle.paddingBottom);
    const journalMax = Math.max(100, contentHeight - last.offsetHeight - 315);
    const journal = bounds(
      'journal-height',
      Math.min(165, journalMax),
      journalMax,
      clamp(height * 0.23, 182, 238),
    );
    describe(last, journal, '审阅记录高度', 'journal-panel', 'horizontal', -1);
  }

  function resize(divider, value) {
    const size = panels[divider.dataset.split];
    // Keep the opposite desktop sidebar stationary when starting from a constrained window.
    if (!lite && size.orientation === 'vertical') {
      const other = panels[divider.dataset.split === 'first' ? 'second' : 'first'];
      if (other.value !== Math.round(other.requested)) preferences[other.key] = other.value;
    }
    preferences[size.key] = clamp(value, size.min, size.max);
    render();
  }
  function reset(divider) {
    delete preferences[panels[divider.dataset.split].key];
    render();
    save();
  }
  function finish() {
    if (!gesture) return;
    const { divider, id } = gesture;
    gesture = null;
    delete divider.dataset.dragging;
    delete document.body.dataset.resizing;
    if (divider.hasPointerCapture(id)) divider.releasePointerCapture(id);
    save();
  }
  for (const divider of dividers) {
    divider.addEventListener('pointerdown', (event) => {
      if (gesture || !event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      divider.focus({ preventScroll: true });
      const size = panels[divider.dataset.split];
      const axis = size.orientation === 'vertical' ? 'clientX' : 'clientY';
      gesture = {
        divider,
        id: event.pointerId,
        axis,
        start: event[axis],
        value: size.value,
        direction: size.direction,
      };
      divider.dataset.dragging = '';
      document.body.dataset.resizing = size.orientation;
      divider.setPointerCapture(event.pointerId);
    });
    divider.addEventListener('pointermove', (event) => {
      if (gesture?.id !== event.pointerId || gesture.divider !== divider) return;
      resize(divider, gesture.value + (event[gesture.axis] - gesture.start) * gesture.direction);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      divider.addEventListener(type, (event) => {
        if (gesture?.id === event.pointerId && gesture.divider === divider) finish();
      });
    }
    divider.addEventListener('dblclick', () => reset(divider));
    divider.addEventListener('keydown', (event) => {
      const size = panels[divider.dataset.split];
      const arrows = size.orientation === 'vertical' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      if (event.key === 'Enter') reset(divider);
      else if (event.key === 'Home') resize(divider, size.min);
      else if (event.key === 'End') resize(divider, size.max);
      else if (arrows.includes(event.key)) {
        const sign = event.key === arrows[0] ? -1 : 1;
        resize(divider, size.value + sign * size.direction * (event.shiftKey ? 40 : 8));
      } else return;
      event.preventDefault();
      event.stopPropagation();
      save();
    });
  }
  window.addEventListener('blur', finish);
  window.addEventListener('resize', () => {
    finish();
    render();
  });
  document.addEventListener('workbench-pane', render);
  new ResizeObserver(render).observe(document.querySelector('.masthead'));
  render();
})();
