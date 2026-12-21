import { openZip } from '../knowledge/zip.js';

const archives = new WeakMap();
const base = '打包结果';

export async function readArchive(blob) {
  if (archives.has(blob)) return archives.get(blob);
  const zip = await openZip(blob, { flatFiles: true });
  if (![...zip.members.values()].some((entry) => entry.bytes)) throw Error('渠道总包为空');
  const seen = new Set();
  for (const name of zip.members.keys()) {
    const key = name.normalize('NFKC').toLowerCase();
    if (
      name.length > 255 ||
      /[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$|%(?:2e|2f|5c|25)/i.test(key) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com\d|lpt\d) *(?:\.|$)/.test(key) ||
      seen.has(key)
    )
      throw Error('总包包含不安全或重复的文件名');
    seen.add(key);
  }
  archives.set(blob, zip);
  return zip;
}

async function exists(dir, name) {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (error) {
    if (error.name === 'NotFoundError') return false;
    if (error.name === 'TypeMismatchError') return true;
    throw error;
  }
}

async function versionDirectory(dir, job) {
  if (!['cocos', 'unity', 'html'].includes(job.engine)) throw Error('渠道任务引擎无效');
  if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted')
    throw Error('需要重新授权写入渠道包保存目录');
  const root = await dir.getDirectoryHandle(base, { create: true });
  let latest = 0;
  for await (const [name, entry] of root.entries()) {
    const match = /^v(\d+)_[a-z][a-z0-9_-]*$/i.exec(name);
    if (!match || entry.kind !== 'directory') continue;
    latest = Math.max(latest, Number(match[1]));
    // Only continue in our prior version if there are no conflicting paths.
    if (name === job.version && name.endsWith('_' + job.engine)) {
      const prefix = dir.name + '/' + base + '/' + name + '/';
      const saved = new Map(job.files.filter((f) => f.path === prefix + f.name).map((f) => [f.name, f]));
      if (!saved.size) continue;
      const existing = new Map();
      let conflict = false;
      for await (const [name, file] of entry.entries()) {
        if (file.kind !== 'file' || !saved.has(name)) {
          conflict = true;
          break;
        }
        existing.set(name, saved.get(name));
      }
      if (!conflict) return { folder: entry, existing };
    }
  }
  while (Number.isSafeInteger(++latest)) {
    const name = 'v' + String(latest).padStart(3, '0') + '_' + job.engine;
    if (await exists(root, name)) continue;
    const target = await root.getDirectoryHandle(name, { create: true });
    job.version = name;
    return { folder: target, existing: new Map() };
  }
  throw Error('打包结果版本号超出范围');
}

async function writeFile(dir, name, bytes) {
  if (await exists(dir, name)) throw Error('同名文件已存在，已停止写入');
  const file = await dir.getFileHandle(name, { create: true });
  const writer = await file.createWritable({ mode: 'exclusive' });
  try {
    if ((await file.getFile()).size) throw Error('同名文件已存在，已停止写入');
    await writer.write(bytes);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

// Serialize version selection across tabs. ZIP members are written as opaque bytes.
export async function saveArchive(blob, dir, job, signal, update, checkpoint) {
  const zip = await readArchive(blob);
  async function write() {
    signal.throwIfAborted();
    const { folder, existing } = await versionDirectory(dir, job);
    job.files = Array.from(zip.members, ([name, entry]) => existing.get(name) || { name, size: entry.bytes });
    const path = dir.name + '/' + base + '/' + folder.name;
    for (const [i, file] of job.files.entries()) {
      if (file.path) continue;
      signal.throwIfAborted();
      job.detail = i + 1 + ' / ' + job.files.length + ' · ' + file.name;
      update();
      const bytes = await zip.get(file.name);
      signal.throwIfAborted();
      await writeFile(folder, file.name, bytes);
      file.path = path + '/' + file.name;
      await checkpoint(job);
    }
    return path;
  }
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request('workbench-directory-export', { signal }, write) : write();
}
