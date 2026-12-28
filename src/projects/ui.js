import { engines } from './model.js';

// Markup is authored here. All project names, metadata, file names and freeform
// text pass through esc, even if they came from a trusted local manifest.
export const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export function when(value) {
  const date = new Date(value);
  if (!Number.isFinite(+date)) return '时间未知';
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  );
}
const icons = {
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  versions:
    'M6 7v10m12-10c0 9-12 3-12 10 M9 4.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0M21 4.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  deliveries: 'm3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  settings:
    'M4 5h9m4 0h3M4 12h3m4 0h9M4 19h9m4 0h3M17 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M11 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13l-2 2 2 2m5-4 2 2-2 2',
  download: 'M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5',
  share: 'M8 11l8-5M8 13l8 5M8 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M22 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  plus: 'M4 12h16M12 4v16',
  star: 'M12 2l3.1 6.37 7.03.98-5.1 4.95 1.23 6.99L12 18l-6.26 3.29 1.23-6.99-5.1-4.95 7.03-.98z',
  edit: 'M4 16l12-12a2.83 2.83 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  close: 'M6 6l12 12M18 6 6 18',
  play: 'M6 4l13 8L6 20z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  back: 'M19 12H5m6-6-6 6 6 6',
};
export const icon = (key) =>
  '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[key] + '"/></svg>';
export const small = (text) => '<span class="pj-muted">' + esc(text) + '</span>';
export const badge = (text, color = '') => '<span class="pj-badge ' + color + '">' + esc(text) + '</span>';
export const action = (id, label, value = '', cls = '', ico = '', extra = '') =>
  '<button type="button" data-pj="' +
  id +
  '" data-value="' +
  esc(value) +
  '" class="' +
  cls +
  '" ' +
  extra +
  '>' +
  (ico ? icon(ico) : '') +
  esc(label) +
  '</button>';
export const primary = (id, label, value = '', ico = '', extra = '') =>
  action(id, label, value, 'accent', ico, extra);
export const link = (id, label, value = '', ico = '') => action(id, label, value, 'text-button pj-link', ico);
export const empty = (title, subtitle, buttons = '', ico = 'folder') =>
  '<div class="pj-void">' +
  icon(ico) +
  '<h3>' +
  esc(title) +
  '</h3><p>' +
  esc(subtitle) +
  '</p><div class="pj-inline">' +
  buttons +
  '</div></div>';
export const option = (value, label, selected = false) =>
  '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label) + '</option>';
export const field = (id, label, value = '', placeholder = '', max = 120, extra = '') =>
  '<label class="pj-field"><span>' +
  esc(label) +
  '</span><input type="text" id="pj-' +
  id +
  '" maxlength="' +
  max +
  '" value="' +
  esc(value) +
  '" placeholder="' +
  esc(placeholder) +
  '" ' +
  extra +
  '></label>';
export const area = (id, label, value = '', placeholder = '', max = 2000) =>
  '<label class="pj-field"><span>' +
  esc(label) +
  '</span><textarea id="pj-' +
  id +
  '" maxlength="' +
  max +
  '" rows="3" placeholder="' +
  esc(placeholder) +
  '">' +
  esc(value) +
  '</textarea></label>';
export const select = (id, label, options) =>
  '<label class="pj-field"><span>' +
  esc(label) +
  '</span><select id="pj-' +
  id +
  '">' +
  options +
  '</select></label>';
export const checkbox = (id, label, checked = false) =>
  '<label class="pj-check"><input type="checkbox" id="pj-' +
  id +
  '" ' +
  (checked ? 'checked' : '') +
  '>' +
  esc(label) +
  '</label>';
export const hint = (text) => '<p class="pj-help">' + esc(text) + '</p>';
export const engineField = (engine) =>
  select(
    'engine',
    '开发入口',
    Object.keys(engines)
      .map((key) => option(key, engines[key], engine === key))
      .join(''),
  );
export const row = (label, value) =>
  '<div class="pj-pair"><span>' + esc(label) + '</span><span>' + esc(value) + '</span></div>';
export function recentRow(r) {
  return (
    '<button type="button" data-pj="resume" data-value="' +
    esc(r.key) +
    '" class="pj-recent-item">' +
    icon('folder') +
    '<span class="pj-ellipsis"><b>' +
    esc(r.name) +
    '</b><small class="pj-ellipsis">' +
    esc(engines[r.engine]) +
    ' · ' +
    (r.folder ? '目录 / ' + esc(r.folder.name) : '此浏览器') +
    ' · ' +
    r.count +
    ' 版' +
    (r.archived ? ' · 已归档' : '') +
    '</small></span>' +
    '<span class="pj-ellipsis">' +
    esc(r.base) +
    (r.drafts ? ' · ' + r.drafts + ' 草稿' : '') +
    '</span><small>' +
    when(r.last) +
    '</small><small>›</small></button>'
  );
}
export const ID = (id) => document.getElementById('pj-' + id);
