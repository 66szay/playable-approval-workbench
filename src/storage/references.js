import { hasHtmlHeader } from '../collaboration/html-source.js';
import { isReferenceFile } from '../collaboration/reference-types.js';
import { encode, hash } from '../knowledge/zip.js';
import { ensureDirectoryAccess, nativeDirectory } from '../projects/storage.js';
import { readKey, transaction, writeKey } from './database.js';
import { outputName, writeNewFile } from './exports.js';
import { projectReferences } from './project-references.js';

const extension = (name) => name.split('.').at(-1).toLowerCase();
const browserFolder = '当前浏览器';
const changed = '参考文件已更改或移除，请重新导入。';

// Keep the index separate from the bytes. Opening a library should never
// read all the originals or ask for access to a previously chosen folder.
export function localReferences(scope, root) {
  const project = root && projectReferences(root);
  const onDisk = (id) => project && id.startsWith('local-disk-');
  const key = 'references.v1/' + encodeURIComponent(scope) + '/';
  const prefix = key + 'items/';
  const content = (id) => key + 'data/' + id;
  const location = key + 'directory';
  const removed = key + 'removed/';
  let current;
  const directory = () => readKey('settings', location);
  const entries = () =>
    transaction(['settings'], 'readonly', (get) =>
      get('settings').getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')),
    );
  const locked = (fn) => (navigator.locks ? navigator.locks.request(key, fn) : fn());

  async function list() {
    const [target, items, disk] = await Promise.all([directory(), entries(), project?.scan()]);
    if (disk) {
      const hidden = await transaction(['settings'], 'readonly', (get) =>
        get('settings').getAll(IDBKeyRange.bound(removed, removed + '\uffff')),
      );
      const skip = new Set(hidden);
      items.push(...disk.items.filter((item) => !skip.has(item.id)));
    }
    current = target || disk;
    return {
      directory: current?.path || browserFolder,
      destination: current?.id || 'browser',
      startIn: current?.folder,
      custom: !!target,
      items: items.sort((a, b) => b.added - a.added),
    };
  }

  async function pick() {
    const parent = window.showDirectoryPicker
      ? await window.showDirectoryPicker({ mode: 'readwrite', id: 'playable-references', startIn: current?.folder })
      : await nativeDirectory('pickParent');
    await ensureDirectoryAccess(parent);
    // The project build scanner already excludes folders with this name.
    const suffix = (await hash(encode(key))).slice(0, 20);
    const folder = await parent.getDirectoryHandle('试玩参考-' + suffix, { create: true });
    const path = parent.name + '/' + folder.name;
    await locked(async () => {
      // Browsers expose display names, not absolute paths. Two different
      // parents named "素材" must not share a model's dependency set.
      let id = crypto.randomUUID();
      const checked = new Set();
      for (const item of await entries()) {
        if (!item.folder || checked.has(item.directoryId)) continue;
        checked.add(item.directoryId);
        if (await folder.isSameEntry(item.folder)) {
          id = item.directoryId;
          break;
        }
      }
      await writeKey('settings', location, { id, folder, path });
    });
    return list();
  }

  async function read(id, signal, prompt = true) {
    signal?.throwIfAborted();
    const item = onDisk(id) ? await project.resolve(id) : await readKey('settings', prefix + id);
    if (!item) throw Error(changed);
    if (onDisk(id) && await readKey('settings', removed + id)) throw Error(changed);
    if (!item.folder) {
      const blob = await readKey('settings', content(id));
      if (!blob) throw Error(changed);
      return blob;
    }
    const folder = item.folder;
    if (
      (await folder.queryPermission()) !== 'granted' &&
      (!prompt || (await folder.requestPermission()) !== 'granted')
    )
      throw Error('请允许读取参考作品目录，或重新选择目录。');
    signal?.throwIfAborted();
    try {
      const file = await (await folder.getFileHandle(item.name)).getFile();
      if (file.size !== item.size) throw Error(changed);
      const bytes = await file.arrayBuffer();
      signal?.throwIfAborted();
      if (item.relative) {
        if (file.lastModified !== item.added) throw Error(changed);
        if (/\.html?$/i.test(file.name) && !hasHtmlHeader(new Uint8Array(bytes)))
          throw Error('无法识别 HTML 内容，请检查文件格式。');
      } else if ((await hash(bytes)) !== item.digest) throw Error(changed);
      return new Blob([bytes]);
    } catch (error) {
      if (error.name === 'NotFoundError') throw Error(changed);
      throw error;
    }
  }

  async function upload(file, destination) {
    if (!isReferenceFile(file.name) || !file.size || file.size > 150 * 1024 * 1024)
      throw Error('请导入支持格式的非空文件，单个不超过 150 MiB。');
    if (
      file.name.length > 150 ||
      outputName(file.name) !== file.name ||
      !file.name.isWellFormed() ||
      /[\u202a-\u202e\u2066-\u2069]/.test(file.name)
    )
      throw Error('参考作品名称无效，请重命名。');
    const bytes = await file.arrayBuffer();
    if (/\.html?$/i.test(file.name) && !hasHtmlHeader(new Uint8Array(bytes)))
      throw Error('无法识别 HTML 内容，请检查文件格式。');
    const digest = await hash(bytes);
    return locked(async () => {
      const target = await directory();
      if (!target && project && destination === current?.id && destination.startsWith('project/')) {
        const result = await project.save(file, bytes, digest);
        await writeKey('settings', removed + result.item.id, undefined);
        return result;
      }
      if ((target?.id || 'browser') !== destination)
        throw Error('保存位置已更改，请重新打开参考作品。');
      const items = await entries();
      const folder = target?.folder;
      if (folder) await ensureDirectoryAccess(folder);
      for (const item of items) {
        if (item.directoryId !== destination || item.digest !== digest ||
            extension(item.name) !== extension(file.name)) continue;
        // An externally changed file must never mask a fresh import.
        if (!folder || (await read(item.id).catch(() => null))) return { item, duplicate: true };
      }
      const blob = new Blob([bytes]);
      let name = file.name;
      if (folder) name = await writeNewFile(folder, name, blob);
      else {
        const used = new Set(items.filter((i) => !i.folder).map((i) => i.name.toLowerCase()));
        for (let n = 2; used.has(name.toLowerCase()); n++) name = outputName(file.name, n);
      }
      const id = 'local-' + crypto.randomUUID();
      const path = (target?.path || browserFolder) + '/' + name;
      const item = { id, path, name, size: file.size, added: Date.now(), digest, folder, directoryId: destination };
      await transaction(['settings'], 'readwrite', (get) => {
        const store = get('settings');
        if (!folder) store.put(blob, content(id));
        store.put(item, prefix + id);
      });
      return { item, duplicate: false };
    });
  }

  async function remove(id) {
    await locked(() =>
      transaction(['settings'], 'readwrite', (get) => {
        if (onDisk(id)) get('settings').put(id, removed + id);
        else {
          get('settings').delete(prefix + id);
          get('settings').delete(content(id));
        }
      }),
    );
    return list();
  }

  return {
    list,
    pick,
    upload,
    remove,
    read,
    async reset() {
      await locked(() => writeKey('settings', location, undefined));
      return list();
    },
  };
}
