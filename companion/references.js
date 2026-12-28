import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { check, id, limit, safeOutput, sha } from './common.js';
import { validateHtml } from './attachments.js';
import { isReferenceFile, maxSelected } from '../src/collaboration/reference-types.js';

const defaultDirectory = (store) => join(store.project.home, 'references');
const folderName = (store) => '试玩参考-' + store.project.id;
const directory = (store) => store.get('referenceDirectory') || defaultDirectory(store);
const entries = (store) => store.get('referenceFiles', []);

// Never accept a destination path from a browser. A custom parent comes from
// the native picker. Check again on use in case an ancestor became a junction.
function checkDirectory(path) {
  check(
    typeof path === 'string' &&
      isAbsolute(path) &&
      (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(path)) &&
      lstatSync(path, { throwIfNoEntry: false })?.isDirectory() &&
      !relative(path, realpathSync(path)),
    '参考作品目录不存在或经过目录链接，请重新选择本机目录。',
  );
}

function createDirectory(path) {
  checkDirectory(dirname(path));
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 });
  checkDirectory(path);
  return path;
}

export function getReferenceDirectory(store) {
  const root = directory(store);
  if (root === defaultDirectory(store)) return createDirectory(root);
  check(basename(root) === folderName(store), '参考作品目录不属于当前工程');
  checkDirectory(root);
  return root;
}

export function setReferenceDirectory(store, parent) {
  let root = null;
  if (parent !== null) {
    root = createDirectory(join(parent, folderName(store)));
  } else createDirectory(defaultDirectory(store));
  store.set('referenceDirectory', root);
  return listReferences(store);
}

// Path-only references must not force every chat message to re-read gigabytes
// of originals. Check the file identity and high-resolution timestamps instead.
function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function fileStat(path) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (stat) check(stat.isFile() && stat.nlink === 1n, '参考作品不能是目录或链接 · ' + basename(path));
  return stat;
}

function available(store, entry, checkedRoots) {
  try {
    const root = dirname(entry.path);
    if (root !== defaultDirectory(store) && basename(root) !== folderName(store)) return false;
    if (!checkedRoots?.has(root)) {
      checkDirectory(root);
      checkedRoots?.add(root);
    }
    const stat = fileStat(entry.path);
    return !!stat && stamp(stat) === entry.stamp;
  } catch {
    return false;
  }
}

function describe(store, entry, checkedRoots) {
  const { id, path, size } = entry;
  return { id, path, size, name: basename(path), missing: !available(store, entry, checkedRoots) };
}

export function listReferences(store) {
  const root = directory(store);
  const checkedRoots = new Set();
  return {
    directory: root,
    destination: sha(root),
    custom: root !== defaultDirectory(store),
    items: entries(store).map((entry) => describe(store, entry, checkedRoots)),
  };
}

// Preserve names (including links between related assets). A removed entry
// leaves its original on disk, so an identical re-upload can reuse that file.
function save(root, name, bytes, hash) {
  const ext = extname(name);
  for (let n = 1; n <= 1000; n++) {
    const path = join(root, n === 1 ? name : basename(name, ext) + ' (' + n + ')' + ext);
    const stat = fileStat(path);
    if (!stat) {
      writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
      return path;
    }
    if (stat.size === BigInt(bytes.length) && sha(readFileSync(path)) === hash) return path;
  }
  check(false, '同名参考作品过多，请更改文件名后再上传。');
}

export function uploadReference(store, name, bytes, destination) {
  safeOutput(name);
  check(name.isWellFormed() && !/[\u202a-\u202e\u2066-\u2069]/.test(name), '参考作品名称包含无效字符');
  check(isReferenceFile(name), '不支持的参考作品格式 · ' + name);
  check(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit.html,
    '请上传非空且不超过 150 MiB 的文件',
  );
  if (/\.html?$/i.test(name)) validateHtml(bytes);
  const root = getReferenceDirectory(store);
  // The browser echoes the directory it saw as an opaque digest, never a path to write.
  check(destination === sha(root), '存放目录已切换，请重新打开参考作品后再上传。', 'CONFLICT', 409);
  const files = entries(store);
  const hash = sha(bytes);
  const duplicate = files.find(
    (f) =>
      f.hash === hash &&
      dirname(f.path) === root &&
      extname(f.path).toLowerCase() === extname(name).toLowerCase() &&
      available(store, f),
  );
  if (duplicate) return { item: describe(store, duplicate), duplicate: true };
  const path = save(root, name, bytes, hash);
  const entry = { id: id('ref'), path, hash, size: bytes.length, stamp: stamp(fileStat(path)) };
  store.set('referenceFiles', [entry, ...files.filter((f) => f.path !== path)]);
  return { item: describe(store, entry), duplicate: false };
}

export function removeReference(store, fileId) {
  const files = entries(store);
  check(
    files.some((f) => f.id === fileId),
    '该参考作品不属于当前工程或已移除。',
    'NOT_FOUND',
    404,
  );
  store.set(
    'referenceFiles',
    files.filter((f) => f.id !== fileId),
  );
  return listReferences(store);
}

function selected(store, files, fileId) {
  const entry = files.find((f) => f.id === fileId);
  check(entry, '该参考作品不属于当前工程或已移除。', 'NOT_FOUND', 404);
  check(
    available(store, entry),
    '参考作品已变化或缺失，请重新上传 · ' + basename(entry.path),
    'CONFLICT',
    409,
  );
  return entry;
}

// Cache and renderer inputs come from this project's index. Grant a model
// access only to registered sidecars in the same folder, never to raw paths.
export function coverSource(store, fileId) {
  const files = entries(store);
  const entry = selected(store, files, fileId);
  const name = basename(entry.path);
  const dependencies = /\.gl(tf|b)$/i.test(name)
    ? files.filter(
        (f) =>
          dirname(f.path) === dirname(entry.path) && /\.(bin|png|jpe?g|webp|bmp|gif|avif)$/i.test(f.path),
      )
    : [];
  return {
    name,
    hash: entry.hash,
    dependencies: dependencies.map((f) => ({ id: f.id, name: basename(f.path) })),
    valid: (ids) =>
      ids.every((id) => {
        const f = dependencies.find((item) => item.id === id);
        return f && available(store, f);
      }),
  };
}

// Only an explicit preview or a visible card can trigger an original read.
export async function readReference(store, fileId) {
  const entry = selected(store, entries(store), fileId);
  const bytes = await readFile(entry.path);
  check(
    bytes.length === entry.size && sha(bytes) === entry.hash && available(store, entry),
    '预览文件已变化，请重新上传。',
    'CONFLICT',
    409,
  );
  return { name: basename(entry.path), bytes };
}

export function prepareReferences(store, ids = []) {
  check(Array.isArray(ids) && ids.length <= maxSelected, '每轮最多引用 ' + maxSelected + ' 个参考作品');
  if (!ids.length) return [];
  check(new Set(ids).size === ids.length, '请勿重复引用参考作品');
  const files = entries(store);
  return ids.map((fileId) => selected(store, files, fileId).path);
}
