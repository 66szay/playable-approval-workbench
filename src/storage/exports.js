import { readKey, writeKey } from './database.js';
import { download } from '../ui/dom.js';

const handles = new Map();
const key = (kind) => 'export-directory-v1-' + kind;
let ready = Promise.resolve(),
  tail = Promise.resolve();
const $ = (id) => document.getElementById(id);

export function outputName(name, number = 0) {
  let clean = String(name)
    .replace(/[\x00-\x1f\\/:*?"<>|]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '');
  let suffix = /\.[a-zA-Z0-9]{1,12}$/.exec(clean)?.[0] || '';
  let base =
    clean
      .slice(0, clean.length - suffix.length)
      .slice(0, 156)
      .replace(/[. ]+$/, '') || '导出';
  if (/^(con|prn|nul|aux|com\d|lpt\d)(\.|$)/i.test(base)) base = '_' + base;
  return base + (number ? ' (' + number + ')' : '') + suffix;
}

async function permission(dir, ask) {
  const mode = { mode: 'readwrite' };
  const state = await dir.queryPermission(mode);
  return state === 'granted' || (ask && (await dir.requestPermission(mode)) === 'granted');
}

export async function writeNewFile(dir, name, blob) {
  for (let i = 0; i < 10000; i++) {
    const target = outputName(name, i);
    try {
      await dir.getFileHandle(target);
      continue;
    } catch (err) {
      if (err.name === 'TypeMismatchError') continue;
      if (err.name !== 'NotFoundError') throw err;
    }
    const file = await dir.getFileHandle(target, { create: true });
    if ((await file.getFile()).size) continue;
    const writer = await file.createWritable({ mode: 'exclusive' });
    try {
      if ((await file.getFile()).size) {
        await writer.abort();
        continue;
      }
      await writer.write(blob);
      await writer.close();
      return target;
    } catch (e) {
      await writer.abort().catch(() => {});
      throw e;
    }
  }
  throw Error('重名文件过多，请更换目录');
}

function recovery(dir, name, error) {
  const dialog = $('export-issue'),
    reason = $('export-reason'),
    grant = $('grant-folder');
  reason.textContent = dir.name + ' / ' + name + ' · ' + error.message;
  grant.disabled = false;
  grant.onclick = async () => {
    grant.disabled = true;
    try {
      if (await permission(dir, true)) dialog.close('retry');
      else reason.textContent = '尚未获准写入。可使用浏览器下载，或取消后重新选择文件夹。';
    } catch (e) {
      reason.textContent = '授权未完成 · ' + e.message;
    } finally {
      grant.disabled = false;
    }
  };
  return new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
    dialog.showModal();
  });
}

function notify(msg) {
  const el = $('saved-file');
  el.hidden = false;
  el.textContent = msg;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => (el.hidden = true), 4000);
}

export function exportFile(kind, name, data, mime) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  async function write() {
    await ready;
    const dir = handles.get(kind);
    if (dir) {
      for (;;) {
        try {
          if (!(await permission(dir, false))) throw Error('需要重新授权写入所选目录');
          const run = () => writeNewFile(dir, name, blob);
          const actual = navigator.locks?.request
            ? await navigator.locks.request('workbench-directory-export', run)
            : await run();
          notify('已保存到 ' + dir.name + ' / ' + actual);
          return actual;
        } catch (error) {
          const decision = await recovery(dir, name, error);
          if (decision === 'retry') continue;
          if (decision === 'default') break;
          throw new DOMException('导出已取消', 'AbortError');
        }
      }
    }
    download(name, blob, blob.type);
    return name;
  }
  const result = tail.then(write);
  tail = result.catch(() => {});
  return result;
}

let recordExport;
export const observeJSON = (fn) => {
  recordExport = fn;
};
export async function exportJSON(name, data) {
  const raw = JSON.stringify(data, null, 2);
  const capture = recordExport?.(name, data, raw);
  const result = await exportFile('json', name, raw, 'application/json;charset=utf-8');
  if (capture) await capture();
  return result;
}

export function mountExports() {
  const supported = typeof window.showDirectoryPicker === 'function';
  const dialog = $('export-settings'),
    state = $('location-state');
  const kinds = ['json', 'package'];
  function render(kind) {
    const dir = handles.get(kind);
    const output = $('folder-' + kind);
    output.textContent = dir?.name || '浏览器默认下载位置';
    output.title = output.textContent;
    output.dataset.active = String(!!dir);
    $('pick-folder-' + kind).disabled = !supported;
    $('pick-folder-' + kind).textContent = dir ? '更换文件夹' : '选择文件夹';
    $('clear-folder-' + kind).disabled = !dir;
    $('location-open').dataset.configured = String(handles.size > 0);
  }
  async function set(kind, dir) {
    if (dir) handles.set(kind, dir);
    else handles.delete(kind);
    render(kind);
    try {
      await writeKey('settings', key(kind), dir);
      state.textContent = dir ? '已记住文件夹「' + dir.name + '」' : '已恢复浏览器默认下载位置';
    } catch {
      state.textContent = '此浏览器无法持久保存目录设置，本次更改仅在当前页面生效。';
    }
  }
  ready = Promise.all(
    kinds.map(async (kind) => {
      try {
        const value = await readKey('settings', key(kind));
        if (supported && value?.kind === 'directory') handles.set(kind, value);
      } catch {
        state.textContent = '浏览器本机存储不可用，使用默认下载。';
      }
      render(kind);
      $('pick-folder-' + kind).onclick = async () => {
        try {
          const dir = await window.showDirectoryPicker({
            id: 'review-' + kind,
            mode: 'readwrite',
            startIn: handles.get(kind) || 'downloads',
          });
          if (!(await permission(dir, true))) throw Error('未取得写入权限，原设置保持不变');
          await set(kind, dir);
        } catch (err) {
          if (err.name !== 'AbortError') state.textContent = err.message;
        }
      };
      $('clear-folder-' + kind).onclick = () => set(kind, undefined);
    }),
  );
  $('location-open').onclick = async () => {
    await ready;
    state.textContent = supported ? '' : '此浏览器不支持选择目录，导出文件仍会通过浏览器下载。';
    dialog.showModal();
  };
  $('location-close').onclick = () => dialog.close();
}
