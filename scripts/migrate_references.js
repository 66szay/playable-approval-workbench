// node scripts/migrate_references.js --project <工程根目录> [--data-dir <服务数据根目录>] [--apply]
// No service startup, Store construction, manifest edit or original deletion.
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { bounded, check, digest, limit, safeOutput, sha } from '../companion/common.js';
import { defaultData, workbenchInfo } from '../companion/project.js';
import { readReference } from '../companion/references.js';
import { validateHtml } from '../companion/attachments.js';
import { isReferenceFile } from '../src/collaboration/reference-types.js';

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
function directory(path) {
  check(stat(path)?.isDirectory() && !relative(path, realpathSync(path)), '目录缺失或经过链接 · ' + path);
  return path;
}
function regular(path) {
  const file = stat(path);
  check(file?.isFile() && file.nlink === 1, '文件缺失或经过链接 · ' + basename(path));
  return file;
}

// Match projectStorage() without invoking createProject(), which creates
// directories and identity markers even when no previous session exists.
function sourceProject(root, id, dataDir) {
  const path = process.platform === 'win32' ? root.toLowerCase() : root;
  const projects = resolve(dataDir, 'projects');
  let key = sha(path).slice(0, 20);
  const marker = join(directory(join(projects, key)), 'workbench.id');
  check(regular(marker).size <= 96, '工程标识文件无效');
  if (readFileSync(marker, 'utf8') !== id) {
    // A reused path gets a separate manifest-specific home, without a
    // second marker. Never fall back to the previous project's index.
    key = sha(path + '\0' + id).slice(0, 20);
    check(stat(join(projects, key)), '工程标识与原参考库不符');
  }
  return { id: key, home: directory(join(projects, key)) };
}

function readIndex(project) {
  const file = join(project.home, 'workbench.sqlite');
  regular(file);
  const wal = stat(file + '-wal');
  if (wal) regular(file + '-wal');
  if (stat(file + '-shm')) regular(file + '-shm');
  check(!stat(file + '-journal'), '参考库尚有事务日志，请在原服务完成事务后重试。');
  check(!wal || stat(file + '-shm'), '参考库的 WAL 文件不完整，请在原服务正常关闭后重试。');
  // Offline: immutable avoids creating WAL/SHM sidecars. Live: a read-only
  // snapshot includes committed WAL rows without triggering a checkpoint.
  const url = pathToFileURL(file);
  url.search = wal ? 'mode=ro' : 'mode=ro&immutable=1';
  const db = new DatabaseSync(url.href, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    const rows = db.prepare("SELECT k, v FROM settings WHERE k IN ('projectId', 'referenceFiles')").all();
    const settings = new Map(rows.map(({ k, v }) => [k, JSON.parse(v)]));
    check(settings.get('projectId') === project.id, '旧参考库的 projectId 不匹配');
    const files = settings.has('referenceFiles') ? settings.get('referenceFiles') : [];
    check(Array.isArray(files), '旧参考清单无效');
    return files;
  } finally {
    db.close();
  }
}

function existing(folder, name, entry) {
  const path = join(folder, name);
  if (!stat(path)) return false;
  directory(folder);
  return regular(path).size === entry.size && sha(readFileSync(path)) === entry.hash;
}

export async function migrateReferences({ project, dataDir = defaultData, apply = false }) {
  check(typeof project === 'string' && project.trim(), '请用 --project 指定工程根目录。');
  const root = directory(resolve(project));
  const info = workbenchInfo(root);
  check(info, '工程清单未通过校验');
  const source = sourceProject(realpathSync(root), info.id, dataDir);
  const files = readIndex(source);
  const store = { project: source, get: (key) => key === 'referenceFiles' ? files : null };
  const destination = join(root, '.workbench', 'references');
  if (stat(destination)) directory(destination);
  const other = ['docs/参考', 'references', 'docs/references'].map((p) => join(root, p));
  const ids = new Set(), pending = new Map();
  let bytes = 0;
  // Validate the entire plan before creating the first file. Use the same
  // directory, stamp, hardlink and SHA checks as the service's preview path.
  for (const entry of files) {
    check(entry && typeof entry.id === 'string' && entry.id && !ids.has(entry.id), '参考作品标识无效或重复');
    ids.add(entry.id);
    check(typeof entry.path === 'string' && isAbsolute(entry.path) && resolve(entry.path) === entry.path,
      '旧参考路径无效');
    const name = safeOutput(basename(entry.path));
    check(isReferenceFile(name) && name.isWellFormed() && !/[\u202a-\u202e\u2066-\u2069]/.test(name),
      '不支持的参考作品名称 · ' + name);
    check(digest(entry.hash) && bounded(entry.size, 1, limit.html), '旧参考摘要或大小无效 · ' + name);
    const parent = dirname(entry.path);
    check(parent === join(source.home, 'references') || basename(parent) === '试玩参考-' + source.id,
      '参考目录不属于当前工程 · ' + name);
    directory(parent);
    check(regular(entry.path).size === entry.size, '参考文件大小已变化 · ' + name);
    const original = await readReference(store, entry.id);
    if (/\.html?$/i.test(name)) validateHtml(original.bytes);
    if (other.some((folder) => existing(folder, name, entry))) continue;
    const target = join(destination, name);
    if (stat(target)) {
      check(existing(destination, name, entry), '目标已存在不同内容的同名文件 · ' + name);
      continue;
    }
    const key = process.platform === 'win32' ? name.toLowerCase() : name;
    if (pending.has(key)) {
      check(pending.get(key).hash === entry.hash, '多个参考目录含有不同内容的同名文件 · ' + name);
      continue;
    }
    pending.set(key, entry);
    bytes += entry.size;
  }
  let copied = 0;
  if (apply && pending.size) {
    check(workbenchInfo(root)?.id === info.id, '工程已切换，请重新核对。');
    if (!stat(destination)) mkdirSync(destination);
    for (const entry of pending.values()) {
      const { name, bytes } = await readReference(store, entry.id);
      writeFileSync(join(directory(destination), name), bytes, { flag: 'wx', mode: 0o600 });
      check(existing(destination, name, entry), '写入校验失败 · ' + name);
      copied++;
    }
  }
  return {
    mode: apply ? 'apply' : 'dry-run',
    source: source.home,
    destination,
    indexed: files.length,
    skipped: files.length - pending.size,
    planned: pending.size,
    bytes,
    copied,
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: { project: { type: 'string' }, 'data-dir': { type: 'string' }, apply: { type: 'boolean' } },
    });
    const result = await migrateReferences({
      project: values.project, dataDir: values['data-dir'], apply: values.apply,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
