import { $ } from '../ui/dom.js';
import { box, el } from './elements.js';

export function chatStrip({ btn, focus, remove, drop }) {
  const strip = $('co-conversations');
  const tabs = new Map();
  let selected;
  function create(tabId) {
    const title = el('span');
    const tab = btn('', () => focus(tabId));
    tab.id = 'co-' + tabId;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'co-stream');
    tab.append(title);
    const close = btn('×', () => remove(tabId));
    close.dataset.closeTab = tabId;
    const row = box('co-conversation', tab, close);
    row.setAttribute('role', 'presentation');
    strip.append(row);
    const view = { row, tab, title, close };
    tabs.set(tabId, view);
    return view;
  }
  function render(chat, drafts) {
    strip.hidden = !chat.tabs;
    if (!chat.tabs) return;
    const active = chat.tabId;
    for (const [id, view] of tabs) {
      if (chat.tabs.some((t) => t.tabId === id)) continue;
      view.row.remove();
      tabs.delete(id);
      drop(id);
    }
    for (const t of chat.tabs) {
      const view = tabs.get(t.tabId) || create(t.tabId);
      const { tab, title, row, close } = view;
      const current = active === t.tabId;
      const draft = drafts.get(t.tabId);
      const busy = !!(t.busy || draft?.sending);
      if (view.busy && !busy) view.unread = true;
      if (current || busy) view.unread = false;
      view.busy = busy;
      const status = t.pending ? '待回应' : t.error || draft?.error ? '出错' : busy ? '运行中' : view.unread ? '有新回复' : '';
      const mode = t.mode === 'read-only' ? '只读' : t.mode === 'workspace-write' ? '工程写入' : '完全访问';
      row.dataset.status = status;
      row.toggleAttribute('data-selected', current);
      tab.setAttribute('aria-selected', String(current));
      tab.tabIndex = current ? 0 : -1;
      tab.title = [t.title, mode, status].filter(Boolean).join(' · ');
      tab.setAttribute('aria-label', tab.title);
      if (title.textContent !== t.title) title.textContent = t.title;
      close.title = busy ? '请先停止该对话或等待完成' : '关闭「' + t.title + '」';
      close.setAttribute('aria-label', close.title);
      close.disabled = busy;
      close.tabIndex = current ? 0 : -1;
    }
    const view = tabs.get(active);
    $('co-stream').setAttribute('aria-labelledby', view.tab.id);
    if (selected !== active) {
      selected = active;
      view.row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  strip.onkeydown = (event) => {
    const buttons = [...strip.querySelectorAll('[role=tab]')];
    const current = buttons.indexOf(event.target);
    if (current < 0) return;
    const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    const target = buttons.at(index % buttons.length);
    target.focus();
    target.click();
  };
  strip.addEventListener('wheel', (event) => {
    if (event.deltaX || event.ctrlKey || event.shiftKey || strip.scrollWidth <= strip.clientWidth) return;
    const before = strip.scrollLeft;
    strip.scrollLeft += event.deltaY;
    if (before !== strip.scrollLeft) event.preventDefault();
  }, { passive: false });
  function clear() {
    strip.replaceChildren();
    tabs.clear();
    selected = null;
  }
  return { render, clear };
}
