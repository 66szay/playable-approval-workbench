import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpathSync, watch } from 'node:fs';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { check, fields, inside, privateFolder, projectFile } from './common.js';
import { defaultData, workbenchInfo } from './project.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const local = (path) =>
  typeof path === 'string' && isAbsolute(path) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(path));

// The browser only has a FileSystemDirectoryHandle. Paths come from local
// configuration, a local file notification or an explicit native selection.
export async function pickDirectory(description, allowNew = false) {
  check(process.platform === 'win32', '仅 Windows 支持系统目录选择器。');
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    $dialog = [Windows.Forms.FolderBrowserDialog]::new()
    $dialog.Description = $env:WB_FOLDER_PROMPT
    $dialog.ShowNewFolderButton = $env:WB_FOLDER_NEW -eq '1'
    try { if ($dialog.ShowDialog() -eq 'OK') { $dialog.SelectedPath } }
    finally { $dialog.Dispose() }
  `;
  try {
    const args = ['-NoProfile', '-NonInteractive', '-STA', '-Command', script];
    const { stdout } = await promisify(execFile)(exe, args, {
      env: { ...process.env, WB_FOLDER_PROMPT: description, WB_FOLDER_NEW: allowNew ? '1' : '0' },
      windowsHide: true,
      timeout: 180000,
    });
    return stdout.trim();
  } catch {
    throw Error('无法完成目录选择，请重试。');
  }
}

function pickProject(folderName) {
  check(process.platform === 'win32', '请通过 --project 指定当前工程目录后重新启动协同服务。');
  return pickDirectory('选择当前工作台工程「' + folderName + '」的根目录以启用协同开发');
}

async function history(file) {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024) return [];
    return JSON.parse(await readFile(file, 'utf8')).filter(local).slice(0, 16);
  } catch {
    return [];
  }
}

async function remember(file, root) {
  const recent = [root, ...(await history(file)).filter((entry) => entry !== root)].slice(0, 16);
  const temporary = file + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(recent), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

// A copied project can have the same id, name and initial HTML. Require the
// fresh, empty proof file created through the exact handle the page opened.
async function match(path, data, home) {
  if (!local(path) || basename(path) !== data.folderName) return null;
  try {
    if (!(await lstat(path)).isDirectory()) return null;
    // Keep the same Windows path representation as createProject(), including
    // user profiles referenced by their short names.
    const root = realpathSync(path);
    // Compare native long paths for the exclusion, even if the launcher used
    // an 8.3 alias for the profile that contains its private data.
    const canonical = realpathSync.native(root);
    const privateData = realpathSync.native(home);
    if (relative(path, root) || inside(canonical, privateData) || inside(privateData, canonical)) return null;
    const marker = projectFile(root, '.workbench/bind-' + data.nonce + '.request');
    const stat = await lstat(marker);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size || Math.abs(Date.now() - stat.mtimeMs) > 300000)
      return null;
    return workbenchInfo(root)?.id === data.id ? root : null;
  } catch {
    return null;
  }
}

function validateBinding(data) {
  fields(data, ['id', 'folderName', 'nonce', 'pick']);
  const { id, folderName, nonce, pick } = data;
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(id), '工程标识无效');
  check(typeof nonce === 'string' && uuid.test(nonce), '工程核验标识无效');
  check(typeof pick === 'boolean', '请明确是否选择工程目录');
  check(
    typeof folderName === 'string' && folderName.length <= 255 && folderName.trim() &&
      !/[\\/:*?"<>|\x00-\x1f]|[ .]$|^(con|prn|nul|aux|com\d|lpt\d)(\.|$)/i.test(folderName),
    '工程目录名无效',
  );
}

export async function resolveBinding(project, data, options = {}) {
  validateBinding(data);
  const { pick, folderName } = data;
  const home = privateFolder(resolve(options.dataDir || defaultData));
  const file = join(home, 'browser-bindings.json');
  if (pick) {
    const chosen = await (options.pickProject || pickProject)(folderName);
    check(chosen, '已取消选择工程目录。', 'PICK_CANCELLED', 409);
    const root = await match(chosen, data, home);
    check(root, '所选目录与当前工程不一致，请选择刚刚打开的工程根目录。', 'PICK_MISMATCH', 409);
    await remember(file, root);
    return root;
  }

  const root = await knownRoot(project, data, options, home, file);
  check(root, '请确认当前工程目录以启用协同开发。', 'PICK_REQUIRED', 409);
  return root;
}

async function knownRoot(project, data, options, home, file, recent) {
  // Test just the named child, without scanning the filesystem or granting
  // access to descendants of a previously selected sibling.
  const parents = new Set(options.projectParents ?? [join(homedir(), 'Documents', '试玩工作台工程')]);
  if (options.resume) parents.add(dirname(resolve(options.resume)));
  if (!project.demo) parents.add(dirname(project.root));
  for (const root of await history(file)) parents.add(dirname(root));
  for (const entry of recent ?? []) {
    if (entry.id === data.id && basename(entry.root) === data.folderName) parents.add(dirname(entry.root));
  }
  const matches = new Set();
  for (const parent of parents) {
    if (!local(parent)) continue;
    const root = await match(join(parent, data.folderName), data, home);
    if (root) matches.add(root);
  }
  if (!matches.size) return null;
  check(matches.size === 1, '多个目录同时匹配，请重试连接。', recent ? 'BIND_FAILED' : 'PICK_REQUIRED', 409);
  const root = matches.values().next().value;
  if (!recent && options.resume && !relative(resolve(options.resume), root)) await remember(file, root);
  return root;
}

async function localVolumes(signal) {
  if (process.platform !== 'win32') return [];
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = '[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in "Fixed","Removable" -and $_.IsReady } | ForEach-Object Name';
  try {
    const { stdout } = await promisify(execFile)(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
      signal, windowsHide: true, timeout: 4000,
    });
    return stdout.split(/\r?\n/).filter((line) => /^[a-z]:\\$/i.test(line));
  } catch {
    return [];
  }
}

// On Windows a recursive fs.watch is a single native change subscription per
// volume, with no directory traversal. Ignore all but this proof. Its location
// is only a hint: the second POST must still pass the regular on-disk checks.
async function observeProof(data, signal) {
  const volumes = await localVolumes(signal);
  const suffix = '\\' + data.folderName + '\\.workbench\\bind-' + data.nonce + '.request';
  const candidates = new Set();
  const watchers = [];
  const seen = Promise.withResolvers();
  signal.throwIfAborted();
  let settle;
  function stop() {
    clearTimeout(settle);
    for (const w of watchers.splice(0)) w.close();
    seen.resolve();
  }
  signal.addEventListener('abort', stop, { once: true });
  for (const drive of volumes) {
    try {
      const w = watch(drive, { recursive: true, persistent: false }, (_, name) => {
        if (!name?.endsWith(suffix) || !watchers.length) return;
        const root = join(drive, dirname(dirname(name)));
        if (!inside(drive, root)) return;
        candidates.add(root);
        // Allow the delete/create pair and reject any concurrent copy of
        // the proof. Don't keep watching while waiting for the browser.
        if (candidates.size > 1) stop();
        else settle ??= setTimeout(stop, 30);
      });
      w.on('error', () => w.close());
      watchers.push(w);
    } catch {
      // A volume can be unavailable or disallow change notifications.
    }
  }
  check(watchers.length, '无法核对本机工程目录，请检查协同服务的目录访问权限。', 'BIND_UNAVAILABLE', 409);
  return async () => {
    // The second POST can narrowly precede the filesystem event.
    const timer = setTimeout(stop, 750);
    await seen.promise;
    clearTimeout(timer);
    return candidates.size === 1 ? candidates.values().next().value : null;
  };
}

// Only a paired, local HTML session can start discovery. Keep at most one
// pending proof per session; switching projects or closing the server cancels it.
export function createDiscovery(project, options = {}) {
  const pending = new Map();
  // Automatic matches never extend persistent native directory permissions.
  const recent = [];
  let closed = false;
  async function resolveProject(data, bearer) {
    validateBinding(data);
    check(!data.pick && bearer, '原页连接只支持自动核对当前工程。');
    check(!closed, '服务已停止', 'OFFLINE', 503);
    const home = privateFolder(resolve(options.dataDir || defaultData));
    const file = join(home, 'browser-bindings.json');
    const previous = pending.get(bearer);
    if (previous?.nonce === data.nonce) {
      check(previous.find && previous.id === data.id && previous.folderName === data.folderName,
        '工程目录核验请求不匹配。', 'CONFLICT', 409);
      const find = previous.find;
      previous.find = null;
      try {
        const path = await find();
        const root = path && await match(path, data, home);
        check(root && pending.get(bearer) === previous, '未能核对当前工程目录，请重试连接。', 'BIND_FAILED', 409);
        if (!recent.some((entry) => entry.id === data.id && entry.root === root)) {
          recent.unshift({ id: data.id, root });
          if (recent.length > 16) recent.pop();
        }
        return root;
      } finally {
        previous.cancel();
      }
    }
    previous?.cancel();
    for (const ticket of pending.values())
      check(ticket.nonce !== data.nonce, '工程核验标识已在使用。', 'CONFLICT', 409);
    check(pending.size < 8, '等待核对的工程过多，请稍后重试。', 'BUSY', 429);
    const controller = new AbortController();
    const cancel = () => {
      clearTimeout(timer);
      controller.abort();
      if (pending.get(bearer) === ticket) pending.delete(bearer);
    };
    const timer = setTimeout(cancel, 8000).unref();
    const ticket = { ...data, cancel };
    pending.set(bearer, ticket);
    try {
      const known = await knownRoot(project, data, options, home, file, recent);
      controller.signal.throwIfAborted();
      if (known) return known;
      ticket.find = await observeProof(data, controller.signal);
      check(false, '请用当前目录句柄重新建立核验文件。', 'RETRY_PROOF', 409);
    } finally {
      if (!ticket.find) cancel();
    }
  }
  return {
    resolve: resolveProject,
    close() {
      closed = true;
      recent.length = 0;
      for (const ticket of pending.values()) ticket.cancel();
    },
  };
}
