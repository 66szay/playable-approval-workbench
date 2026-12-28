import { $ } from './dom.js';

document.querySelector('.release-tag').textContent = 'v' + window.reviewPackage.release.version;

// Both editions use the same switcher. Only the highlight changes its origin.
const tabs = document.querySelector('.work-tabs');
let selected = tabs.querySelector('[aria-pressed=true]');
document.addEventListener('workbench-pane', () => {
  const next = tabs.querySelector('[aria-pressed=true]');
  if (!next || selected === next) return;
  const dx = selected ? selected.offsetLeft - next.offsetLeft : 0;
  next.style.setProperty('--tab-from', dx + 'px');
  selected = next;
});

// Keep the existing iframe, splitter preferences and live selection when enlarging the preview.
const focusStage = $('focus-stage');
function expand(active) {
  document.body.toggleAttribute('data-focus-stage', active);
  focusStage.setAttribute('aria-pressed', String(active));
  focusStage.title = active ? '退出专注预览 · Esc' : '专注预览，暂时收起周边面板';
}
function restore() {
  if (document.body.hasAttribute('data-focus-stage')) expand(false);
}
focusStage.addEventListener('click', () => expand(!document.body.hasAttribute('data-focus-stage')));
document.addEventListener('workbench-pane', restore);
new MutationObserver(() => {
  if ($('game-actions').hidden) restore();
}).observe($('game-actions'), { attributes: true, attributeFilter: ['hidden'] });
if (document.body.classList.contains('lite')) $('brush-button').addEventListener('click', restore);
window.addEventListener(
  'keydown',
  (event) => {
    const menu = event.key === 'Escape' && document.querySelector('#scene-menu:popover-open,#autoplay-menu:popover-open');
    if (menu) {
      menu.hidePopover();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (
      event.key !== 'Escape' ||
      !document.body.hasAttribute('data-focus-stage') ||
      document.querySelector(
        'dialog[open], .pj-cmd[open], #theme-menu:not([hidden]), #type-legend:popover-open',
      ) ||
      event.target.closest('input, textarea, select, [contenteditable]')
    )
      return;
    restore();
    focusStage.focus({ preventScroll: true });
    event.preventDefault();
    event.stopImmediatePropagation();
  },
  true,
);

// The type key uses a native light-dismiss popover, including on touch screens.
const legend = $('type-legend');
if (legend) {
  legend.addEventListener('toggle', () => {
    if (!legend.matches(':popover-open')) return;
    const rect = $('legend-button').getBoundingClientRect();
    legend.style.left =
      Math.max(8, Math.min(innerWidth - legend.offsetWidth - 8, rect.right - legend.offsetWidth)) + 'px';
    legend.style.top =
      (rect.bottom + legend.offsetHeight + 12 > innerHeight
        ? rect.top - legend.offsetHeight - 6
        : rect.bottom + 6) + 'px';
  });
  window.addEventListener('resize', () => legend.hidePopover());
}

// Long guides keep their searchable text and download links, with a short jump list.
const guide = $('skill-guide');
const sections = [...guide.querySelectorAll('section > h3:first-child')];
const jump = document.createElement('select');
jump.setAttribute('aria-label', '跳转到指南章节');
jump.add(new Option('章节', ''));
sections.forEach((heading, i) => jump.add(new Option(heading.textContent.trim(), String(i))));
guide.querySelector('header h2').after(jump);
jump.addEventListener('change', () => {
  if (jump.value === '') return;
  const heading = sections[Number(jump.value)];
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: 'start' });
  jump.value = '';
});

// One non-interactive hint for compact controls. Use textContent even for dynamic project names.
const hint = document.createElement('div');
hint.id = 'control-hint';
hint.popover = 'manual';
hint.setAttribute('role', 'tooltip');
document.body.append(hint);
const controls = [
  '.masthead button',
  '.masthead summary',
  '.pj-actions > summary',
  '.pj-entry button',
  '.pj-demo button',
  '.stage-edit-tools button',
  '#brush-tools button',
  '#game-actions button',
  '.tree-actions button',
  '#ds-bar button',
  '.work-tabs button',
  '.tool-cluster button',
  '#legend-button',
  'button[title][aria-label]:not(.tl-key, .tl-tick, .tree-visibility, .tree-expander)',
].join(',');
const names = {
  'refresh-tree': '刷新对象层级',
  'pick-button': '选择对象',
  'multi-select': '多选',
  'world-toggle': '编辑器相机',
  'brush-button': '画笔批注',
  'brush-clear': '清空画笔',
  'brush-undo': '撤销一笔',
};
for (const [id, name] of Object.entries(names)) $(id)?.setAttribute('aria-label', name);
let owner, timer, title;
function closeHint() {
  clearTimeout(timer);
  if (!owner) return;
  if (title && !owner.hasAttribute('title')) owner.title = title;
  if (owner.getAttribute('aria-describedby') === hint.id) owner.removeAttribute('aria-describedby');
  if (hint.matches(':popover-open')) hint.hidePopover();
  owner = null;
}
function showHint(target, delayToken) {
  const control = target.closest?.(controls);
  if (!control || control === owner) return;
  closeHint();
  const label = control.getAttribute('aria-label') || control.textContent.trim().replace(/\s+/g, ' ');
  title = control.title;
  if (!title && !label) return;
  const text =
    !title || label.startsWith(title)
      ? label
      : !label ||
          title.startsWith(label) ||
          control.matches('[data-tool], #theme-button, #import-button, #focus-stage')
        ? title
        : label + ' · ' + title;
  owner = control;
  // Suppress the delayed browser tooltip. A state change can supply a new title meanwhile.
  if (title) control.removeAttribute('title');
  timer = setTimeout(
    () => {
      if (!control.isConnected || !control.getClientRects().length) return closeHint();
      const rect = control.getBoundingClientRect();
      hint.textContent = text;
      hint.showPopover();
      if (!control.hasAttribute('aria-describedby') && text !== label)
        control.setAttribute('aria-describedby', hint.id);
      const left = rect.left + (rect.width - hint.offsetWidth) / 2;
      const top =
        rect.bottom + 8 + hint.offsetHeight <= innerHeight - 6
          ? rect.bottom + 8
          : rect.top - hint.offsetHeight - 8;
      hint.style.left = Math.max(6, Math.min(left, innerWidth - hint.offsetWidth - 6)) + 'px';
      hint.style.top = Math.max(6, top) + 'px';
    },
    parseFloat(getComputedStyle(control).getPropertyValue(delayToken)),
  );
}
document.addEventListener('pointerover', (event) => {
  if (event.pointerType !== 'touch' && !event.buttons) showHint(event.target, '--hint-hover-delay');
});
document.addEventListener('focusin', (event) => {
  if (event.target.matches(':focus-visible')) showHint(event.target, '--hint-focus-delay');
});
for (const event of ['pointerout', 'focusout']) {
  document.addEventListener(event, (e) => {
    if (owner?.contains(e.target) && !owner.contains(e.relatedTarget)) closeHint();
  });
}
for (const event of ['pointerdown', 'click', 'scroll', 'keydown', 'resize', 'blur'])
  window.addEventListener(event, closeHint, true);
