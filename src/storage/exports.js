import { readKey, writeKey } from './database.js';
import { download } from '../ui/dom.js';

const handles = new Map();
const defaults = {
  json: '浏览器默认下载位置',
  package: '浏览器默认下载位置',
  channel: '未设置独立渠道目录',
  presets: '未选择预设库',
};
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

async function permission(dir, ask, access = 'readwrite') {
  const mode = { mode: access };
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

function enqueueWrite(write) {
  const result = tail.then(write);
  tail = result.catch(() => {});
  return result;
}

function exclusiveWrite(write) {
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request('workbench-directory-export', write) : write();
}

// The caller captures the destination at submission. A change in settings while
// the job runs must not redirect in-flight files or trigger a browser download.
export async function saveChannelFile(dir, packageName, name, blob) {
  if (!dir) throw Error('请先选择渠道包保存目录');
  for (const part of [packageName, name]) {
    if (typeof part !== 'string' || !part || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(part)) {
      throw Error('渠道包名或产物文件名无效');
    }
  }
  if (!(blob instanceof Blob) || !blob.size) throw Error('渠道产物为空');
  return enqueueWrite(() =>
    exclusiveWrite(async () => {
      if (!(await permission(dir, false))) throw Error('需要重新授权写入渠道包保存目录');
      // A package label is a directory, so keep internal dots even before a version suffix.
      const target = await dir.getDirectoryHandle(packageName, { create: true });
      const actual = await writeNewFile(target, name, blob);
      return packageName + '/' + actual;
    }),
  );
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
          const actual = await exclusiveWrite(() => writeNewFile(dir, name, blob));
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
  return enqueueWrite(write);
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

export async function getExportFolder(kind) {
  await ready;
  return handles.get(kind);
}

function renderFolder(kind) {
  const dir = handles.get(kind);
  const output = $('folder-' + kind);
  output.textContent = dir?.name || defaults[kind];
  output.title = output.textContent;
  output.dataset.active = String(!!dir);
  $('pick-folder-' + kind).disabled = typeof window.showDirectoryPicker !== 'function';
  $('pick-folder-' + kind).textContent = dir ? '更换文件夹' : '选择文件夹';
  $('clear-folder-' + kind).disabled = !dir;
  $('location-open').dataset.configured = String(handles.size > 0);
}

async function setFolder(kind, dir) {
  await ready;
  if (dir) handles.set(kind, dir);
  else handles.delete(kind);
  renderFolder(kind);
  window.dispatchEvent(new CustomEvent('workbench-folders-changed', { detail: { kind } }));
  const state = $('location-state');
  try {
    await writeKey('settings', key(kind), dir);
    state.textContent = dir
      ? '已记住文件夹「' + dir.name + '」'
      : kind === 'channel' || kind === 'presets'
        ? '已清除本机目录设置，文件保持不变。'
        : '已恢复浏览器默认下载位置';
  } catch {
    state.textContent = '此浏览器无法持久保存目录设置，本次更改仅在当前页面生效。';
  }
}

// Invoke from the original click so the native picker has user activation.
export async function pickExportFolder(kind) {
  if (!Object.hasOwn(defaults, kind)) throw Error('目录类型无效');
  if (typeof window.showDirectoryPicker !== 'function') throw Error('此浏览器不支持选择目录');
  const mode = kind === 'presets' ? 'read' : 'readwrite';
  let dir;
  try {
    dir = await window.showDirectoryPicker({
      id: 'review-' + kind,
      mode,
      startIn: handles.get(kind) || 'downloads',
    });
  } catch (err) {
    if (err.name === 'AbortError') return;
    throw err;
  }
  if (!(await permission(dir, true, mode))) {
    throw Error(mode === 'read' ? '未取得预设库读取权限，原设置保持不变' : '未取得写入权限，原设置保持不变');
  }
  await setFolder(kind, dir);
  return dir;
}

export function mountExports() {
  const supported = typeof window.showDirectoryPicker === 'function';
  const dialog = $('export-settings'),
    state = $('location-state');
  ready = Promise.all(
    Object.keys(defaults).map(async (kind) => {
      try {
        const value = await readKey('settings', key(kind));
        if (supported && value?.kind === 'directory') handles.set(kind, value);
      } catch {
        state.textContent = '无法恢复本机目录设置，请重新选择文件夹。';
      }
      renderFolder(kind);
      $('pick-folder-' + kind).onclick = async () => {
        try {
          await pickExportFolder(kind);
        } catch (err) {
          state.textContent = err.message;
        }
      };
      $('clear-folder-' + kind).onclick = () => setFolder(kind, undefined);
    }),
  );
  $('location-open').onclick = async () => {
    await ready;
    state.textContent = supported ? '' : '此浏览器不支持选择目录，导出文件仍会通过浏览器下载。';
    dialog.showModal();
  };
  $('location-close').onclick = () => dialog.close();
}
