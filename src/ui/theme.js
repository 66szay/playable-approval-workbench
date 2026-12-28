(() => {
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const key = 'playable-review-theme-v1';
  const themes = new Map([
    ['graphite', '石墨蓝'],
    ['iris', '暮光紫'],
    ['lagoon', '深海青'],
    ['paper', '云雾白'],
    ['apricot', '杏仁橙'],
    ['rose', '樱花粉'],
  ]);
  const toggle = $('theme-button'),
    menu = $('theme-menu'),
    grid = $('theme-grid');

  function apply(theme, save) {
    if (!themes.has(theme)) theme = 'graphite';
    root.dataset.theme = theme;
    $('theme-name').textContent = themes.get(theme);
    toggle.title = '工作台配色 · ' + themes.get(theme);
    for (const item of grid.children) item.setAttribute('aria-pressed', String(item.dataset.theme === theme));
    if (save) {
      try {
        localStorage.setItem(key, theme);
      } catch {}
    }
  }
  function place() {
    if (menu.hidden) return;
    const rect = toggle.getBoundingClientRect();
    menu.style.left =
      Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + 'px';
    menu.style.top = Math.max(8, Math.min(rect.bottom + 8, innerHeight - menu.offsetHeight - 8)) + 'px';
  }
  function show(open, focus) {
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) place();
    if (focus) (open ? grid.querySelector('[aria-pressed=true]') : toggle).focus({ preventScroll: true });
  }
  for (const [theme, title] of themes) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.theme = theme;
    const swatch = document.createElement('span'),
      label = document.createElement('span');
    swatch.className = 'preview';
    swatch.setAttribute('aria-hidden', 'true');
    label.className = 'choice';
    label.textContent = title;
    button.append(swatch, label);
    button.addEventListener('click', () => {
      apply(theme, true);
      show(false, true);
    });
    grid.append(button);
  }
  let preference;
  try {
    preference = localStorage.getItem(key);
  } catch {}
  apply(preference, false);
  toggle.addEventListener('click', () => show(menu.hidden, true));
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place);
  function outside(event) {
    if (!menu.hidden && !menu.contains(event.target) && !toggle.contains(event.target)) show(false, false);
  }
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  // The browser moves focus into the sandbox without sending a parent pointerdown.
  window.addEventListener('blur', () => show(false, false));
  window.addEventListener(
    'keydown',
    (event) => {
      if (menu.hidden) return;
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[event.key];
      if (event.key === 'Escape') show(false, true);
      else if (step) {
        const items = [...grid.children],
          i = items.indexOf(document.activeElement);
        items[(i + step + items.length) % items.length].focus();
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  // All workbench icons use the same stroke and follow the active theme.
  function icon(selector, d) {
    for (const host of document.querySelectorAll(selector)) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg'),
        path = document.createElementNS(ns, 'path');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('class', 'ui-icon');
      svg.setAttribute('aria-hidden', 'true');
      path.setAttribute('d', d);
      svg.append(path);
      host.prepend(svg);
    }
  }
  icon(
    '#theme-button',
    'M12 3a9 9 0 1 0 0 18c1.4 0 2-1.4 1.2-2.4C11.6 16.4 13 15 15 15h2c2.6 0 4-1.7 4-4 0-4.6-4-8-9-8ZM7.2 13a.6.6 0 1 0 .1 0M9 8a.6.6 0 1 0 .1 0M14 7a.6.6 0 1 0 .1 0M17 10a.6.6 0 1 0 .1 0',
  );
  icon(
    '#skill-guide-button',
    'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9.3 9a2.7 2.7 0 1 1 4.3 2.2c-1.3 1-1.6 1.2-1.6 2.4M12 17h.01',
  );
  icon(
    '#import-button,#stage-import,#pj-open-folder',
    'M3 18V6a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v2M3 18l2.5-7H22l-2 7a1.5 1.5 0 0 1-1.5 1H4a1 1 0 0 1-1-1Z',
  );
  icon('#export-game', 'M14 4h6v6m0-6-9 9m-2-8H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4');
  icon('#export-button', 'M12 3v12m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4');
  icon(
    '[data-work=review],.object-symbol',
    'M4 9V5a1 1 0 0 1 1-1h4m6 0h4a1 1 0 0 1 1 1v4M4 15v4a1 1 0 0 0 1 1h4m1-10 4.5 11 1.6-5 5-1.6Z',
  );
  icon(
    '[data-work=materials]',
    'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM5 17C14 16 16 11 17 5M10 20c5-1 8-4 10-9',
  );
  icon(
    '[data-work=params]',
    'M4 7h4m4 0h8M4 17h9m4 0h3M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm5 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  );
  icon('[data-work=codex]', 'M4 4h16v16H4zM8 9l3 3-3 3m5 0h4');
  icon('[data-work=packages]', 'M8 5H5v16h14V5h-3M9 3h6v4H9zM8 14l3 3 5-6');
  icon('[data-work=assets]', 'M4 4h6v6H4Zm10 0h6v6h-6ZM4 14h6v6H4Zm10 0h6v6h-6Z');
  icon('.hierarchy h2', 'm12 3 10 5-10 5L2 8ZM2 12l10 5 10-5M2 16l10 5 10-5');
  icon(
    '#review-pane .panel-title h2',
    'M4 6h6m4 0h6M4 12h11m4 0h1M4 18h2m4 0h10M14 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm5 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-9 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  );
  icon('.note-composer h2', 'M4 4h16v13H9l-5 4ZM8 9h8m-8 4h5');
  icon('.journal h2', 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2');
  icon('#world-toggle', 'M3 6h12v12H3Zm12 4 6-3v10l-6-3Z');
  icon('[data-tool=hand]', 'M5 3 20 13l-7 1-3 7Z');
  icon('[data-tool=move]', 'M12 2v20M2 12h20M9 5l3-3 3 3m4 4 3 3-3 3M9 19l3 3 3-3M5 9l-3 3 3 3');
  icon('[data-tool=rotate]', 'M20 10a8 8 0 1 0-1.5 7M20 4v6h-6');
  icon('[data-tool=scale]', 'M14 4h6v6m0-6-8 8m-2 8H4v-6m0 6 5-5');
  icon('#brush-button', 'm14 6 4 4M4 16 16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1Z');
  icon('#update-button', 'M6 16H5a4 4 0 0 1 0-8 7 7 0 0 1 13.4 1 3.5 3.5 0 0 1 .6 7h-1M12 11v10m-4-4 4 4 4-4');
  icon('#refresh-tree', 'M20 10a8 8 0 0 0-14-4L3 9m0-6v6h6m-5 5a8 8 0 0 0 14 4l3-3m0 6v-6h-6');
  icon('#legend-button', 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 16v-5m0-4v.4');
  icon('#multi-select,#pick-multiple', 'M4 3h12v12H4zM9 19v2h11V9h-2M7 9l2 2 4-5');
  icon('#pick-bottom', 'M8 5 2 8l6 3m8-6 6 3-6 3M2 13l6 3m8 0 6-3M12 2v12m-3-3 3 3 3-3M2 17l10 5 10-5');
  icon('#focus-stage', 'M3 9V4h6m6 0h6v5m0 6v5h-6M9 20H3v-5');
  icon('.pj-welcome button', 'M6 18 18 6M7 6h11v11');
  icon('.pj-recent-head [data-pj=recent]', 'm9 6 6 6-6 6');
  icon('.pj-recent-head h3', 'M3 10a9 9 0 1 1 2 8M3 4v6h6m3-3v6l4 2');
  icon('#pj-save', 'M4 4h12l4 4v12H4zM8 4v6h8V4M8 20v-6h8v6');
  icon('#pj-export-options [data-pj=deliveries]', 'm3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10');
  icon('#pj-export-options [data-pj=backup]', 'M3 4h18v5H3zM5 9v11h14V9M10 13h4');
  icon('#pj-tool-options [data-pj=recent]', 'M4 7h16l-4-4M20 17H4l4 4');
  icon('#pj-tool-options [data-pj=settings]', 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z');
  icon('#object-note-button', 'M4 4h16v13H9l-5 4ZM9 10.5h6M12 7.5v6');
  icon('#restart-button', 'M3 11a9 9 0 1 1 2 7M3 5v6h6M11 9l5 3-5 3Z');
  icon('#switch-game', 'M4 7h16l-4-4M20 17H4l4 4');
  icon('#close-game', 'M6 6l12 12M6 18 18 6');
  icon('#copy-summary', 'M9 9h11v12H9ZM5 15H3V3h11v2');
  icon('#undo-transform,#brush-undo', 'M9 4 3 10l6 6M4 10h9c5 0 7 3 7 9');
  icon('.stage #brush-clear', 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7');
  icon('#add-note', 'M5 12h14M12 5v14');
})();
