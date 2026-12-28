import { isReferenceFile } from '../collaboration/reference-types.js';
import { encode, hash } from '../knowledge/zip.js';
import { writeNewFile } from './exports.js';

// Only look in explicit reference locations. A project's entry, build
// history, acceptance screenshots and unrelated HTML must stay out.
const fallback = '.workbench/references';
const paths = ['docs/参考', 'references', 'docs/references', fallback];

async function folderAt(root, path, create = false) {
  let folder = root;
  try {
    for (const part of path.split('/')) folder = await folder.getDirectoryHandle(part, { create });
    return folder;
  } catch (error) {
    if (!create && ['NotFoundError', 'TypeMismatchError'].includes(error.name)) return null;
    throw error;
  }
}

export function projectReferences(root) {
  let target;
  const files = new Map();
  async function describe(folder, path, file) {
    const { name, size, lastModified } = file;
    const relative = path + '/' + name;
    const id = 'local-disk-' + await hash(encode(JSON.stringify([relative, size, lastModified])));
    const item = {
      id, name, size, folder, relative, added: lastModified,
      path: root.name + '/' + relative,
      directoryId: 'project/' + path,
    };
    files.set(id, item);
    return item;
  }

  async function scan() {
    files.clear();
    target = null;
    for (const path of paths) {
      const folder = await folderAt(root, path);
      if (!folder) continue;
      target ??= { path, folder };
      for await (const handle of folder.values()) {
        if (handle.kind !== 'file' || !isReferenceFile(handle.name)) continue;
        try {
          const file = await handle.getFile();
          if (file.size && file.size <= 150 * 1024 * 1024) await describe(folder, path, file);
        } catch (error) {
          if (error.name !== 'NotFoundError') throw error;
        }
      }
    }
    // Merely opening the library must not create files or modify the project.
    target ??= { path: fallback, folder: null };
    return {
      path: root.name + '/' + target.path,
      id: 'project/' + target.path,
      folder: target.folder || root,
      items: [...files.values()],
    };
  }

  async function resolve(id) {
    if (!target) await scan();
    return files.get(id);
  }

  async function save(file, bytes, digest) {
    const { path } = target;
    const folder = await folderAt(root, path, path === fallback);
    if (!folder || (target.folder && !(await target.folder.isSameEntry(folder))))
      throw Error('工程参考目录已变化，请重新打开参考作品。');
    target.folder = folder;
    for (const item of files.values()) {
      if (item.directoryId !== 'project/' + path || item.size !== bytes.byteLength ||
          item.name.split('.').at(-1).toLowerCase() !== file.name.split('.').at(-1).toLowerCase()) continue;
      const original = await folder.getFileHandle(item.name).then((h) => h.getFile()).catch(() => null);
      if (original?.size === item.size && original.lastModified === item.added &&
          (await hash(await original.arrayBuffer())) === digest) return { item, duplicate: true };
    }
    const name = await writeNewFile(folder, file.name, new Blob([bytes]));
    const saved = await (await folder.getFileHandle(name)).getFile();
    if (saved.size !== bytes.byteLength || (await hash(await saved.arrayBuffer())) !== digest)
      throw Error('工程参考作品写入校验失败。');
    return { item: await describe(folder, path, saved), duplicate: false };
  }

  return { scan, resolve, save };
}
