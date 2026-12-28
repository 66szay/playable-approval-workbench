import { $, element } from '../ui/dom.js';

export const el = (tag, text, cls = '') => element(tag, cls, text);
export const box = (cls, ...children) => {
  const node = el('div', undefined, cls);
  node.append(...children);
  return node;
};
export const time = (iso) =>
  new Date(iso).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
export const short = (hash) => (hash ? hash.slice(0, 12) + '…' : '—');
export const shown = (v) => (v === undefined ? '启动时核对' : JSON.stringify(v));
export const states = {
  planned: '已预检',
  waiting: '待确认',
  queued: '排队中',
  running: '验收中',
  succeeded: '导出成功',
  failed: '失败',
  stale: '计划失效',
  cancelled: '已取消',
  interrupted: '已中断',
};
export const kinds = {
  'review.approved': '通过',
  'review.changes': '退回',
  'review.proposals': '历史建议',
  'review.annotation': '批注',
  'review.history': '待确认建议',
  'review.rewind': '回溯',
};
export function field(name, value = '') {
  const control = el('input');
  control.value = value;
  control.setAttribute('aria-label', name);
  const label = el('label', name);
  label.append(control);
  return { control, label };
}
export function toggle(text, checked = false) {
  const control = el('input');
  control.type = 'checkbox';
  control.checked = checked;
  const label = el('label');
  label.append(control, text);
  return { control, label };
}

export function controls(notice) {
  const dialog = $('co-dialog'),
    body = $('co-dialog-body'),
    actions = $('co-dialog-actions'),
    error = $('co-dialog-error');
  // A shared dialog may be replaced in place, without a native close event.
  let onDismiss;
  function dismiss() {
    const cleanup = onDismiss;
    onDismiss = null;
    cleanup?.();
  }
  const close = () => {
    dismiss();
    dialog.close();
  };
  dialog.addEventListener('close', () => {
    if (!dialog.open) dismiss();
  });
  const show = (message) => {
    if (!dialog.open) {
      notice(message);
      return;
    }
    error.hidden = !message;
    error.textContent = message;
  };
  function wire(button, fn) {
    button.onclick = async () => {
      if (button.dataset.locked) return;
      button.dataset.locked = '1';
      button.setAttribute('aria-busy', 'true');
      if (dialog.open) show('');
      try {
        await fn();
      } catch (e) {
        show(e.message);
      } finally {
        delete button.dataset.locked;
        button.removeAttribute('aria-busy');
      }
    };
    return button;
  }
  const btn = (title, fn, cls = '') => {
    const b = el('button', title, cls);
    b.type = 'button';
    return wire(b, fn);
  };
  const open = (title, contents, buttons = [], cleanup) => {
    dismiss();
    $('co-dialog-title').textContent = title;
    if (body.contains($('co-options'))) $('co-park').append($('co-options'));
    body.replaceChildren(...contents);
    actions.replaceChildren(...buttons);
    error.hidden = true;
    if (!dialog.open) dialog.showModal();
    onDismiss = cleanup;
    body.scrollTop = 0;
  };
  $('co-close').onclick = close;
  return { dialog, body, actions, open, close, show, wire, btn };
}
