import { encode, hash } from '../knowledge/zip.js';

// The website can rebuild manifest.json. Only the on-disk preset folders are
// authoritative. Keep the selected directories private and never update them.
const readers = new WeakMap();
const leaf = (name) => typeof name === 'string' && name.trim() && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name);
const record = (v) => v && typeof v === 'object' && !Array.isArray(v);

async function fromHandle(root, visit, errors) {
  async function scan(dir, path, depth) {
    const read = async (key) => (await dir.getFileHandle(key)).getFile();
    try {
      for await (const [name, entry] of dir.entries()) {
        if (name === 'preset.json' && entry.kind === 'file') await visit(dir.name, path, read);
        // Only traverse <root>/<id> and <root>/presets/<id>.
        if (entry.kind === 'directory' && (depth === 0 || (depth === 1 && dir.name === 'presets')))
          await scan(entry, path + '/' + name, depth + 1);
      }
    } catch (e) {
      if (!depth) throw Error('无法读取预设目录，请重新授权 · ' + e.message);
      errors.push(path + ' · 无法读取该目录，请检查权限');
    }
  }
  await scan(root, root.name, 0);
}

async function fromFiles(files, visit, errors) {
  const folders = new Map();
  for (const file of files) {
    const parts = file.webkitRelativePath?.split('/');
    if (!parts || parts.length < 2 || parts.length > 4 || (parts.length === 4 && parts[1] !== 'presets'))
      continue;
    const filename = parts.pop();
    if (!parts.every(leaf) || !leaf(filename) || filename !== file.name) continue;
    const path = parts.join('/');
    if (!folders.has(path)) folders.set(path, new Map());
    const folder = folders.get(path);
    if (folder.has(filename)) {
      errors.push(path + '/' + filename + ' · 文件重名');
      folder.set(filename, null);
    } else folder.set(filename, file);
  }
  for (const [path, folder] of folders) {
    if (folder.has('preset.json'))
      await visit(path.split('/').at(-1), path, async (name) => folder.get(name));
  }
}

async function readDocument(read, folder) {
  const source = await read('preset.json').catch(() => null);
  if (!source) throw Error('无法读取 preset.json，请检查目录权限并刷新预设');
  if (source.size > 2 * 1024 * 1024) throw Error('预设 JSON 超过 2 MiB');
  let doc;
  try {
    doc = JSON.parse((await source.text()).replace(/^\uFEFF/, ''));
  } catch {
    throw Error('无法解析 preset.json，请检查文件或重新选择预设目录');
  }
  if (!record(doc) || doc.schemaVersion !== 1) throw Error('不支持的预设版本，需 schemaVersion 1');
  if (!leaf(doc.id) || doc.id !== folder) throw Error('预设 ID 与目录名不一致');
  if (
    typeof doc.name !== 'string' ||
    !doc.name.trim() ||
    !['html', 'cocos', 'unity'].includes(doc.engine) ||
    !record(doc.config) ||
    !record(doc.assets)
  )
    throw Error('预设缺少有效的名称、引擎、配置或附件清单');
  return doc;
}

export async function scanPresets(source) {
  const errors = [],
    byId = new Map();
  async function visit(folder, path, read) {
    try {
      const { id, name, engine, updatedAt } = await readDocument(read, folder);
      if (byId.has(id)) {
        byId.set(id, null);
        throw Error('预设 ID 重复，已停用所有同 ID 预设');
      }
      const item = { id, name, engine, updatedAt: typeof updatedAt === 'string' ? updatedAt : '' };
      readers.set(item, read);
      byId.set(id, item);
    } catch (e) {
      errors.push(path + ' · ' + e.message);
    }
  }
  if (source?.kind === 'directory') await fromHandle(source, visit, errors);
  else await fromFiles(source || [], visit, errors);
  const items = [...byId.values()].filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!items.length && !errors.length) errors.push('未找到预设，请选择含 presets 或 preset.json 的文件夹');
  return { items, errors };
}

// Read attachments only for the selected preset. Copy their bytes once so a
// later edit on disk cannot change a queued upload after the digest is shown.
export async function readPreset(item) {
  const read = readers.get(item);
  if (!read) throw Error('请重新读取预设目录');
  const doc = await readDocument(read, item.id);
  if (doc.engine !== item.engine || doc.name !== item.name) throw Error('预设名称或引擎已变化，请刷新预设');
  const refs = doc.assets,
    hashes = [];
  async function attachment(ref, kind) {
    if (ref == null) return null;
    const js = kind === 'JS',
      ext = js ? /\.js$/i : kind === 'Logo' ? /\.(png|jpe?g|webp)$/i : /\.(png|jpe?g|webp|gif)$/i;
    const file = ref.file,
      name = ref.name ?? file;
    if (!leaf(file) || !leaf(name) || !ext.test(file) || !ext.test(name))
      throw Error(kind + ' 附件名称或类型无效');
    const source = await read(file).catch(() => null);
    if (!source || !source.size) throw Error(kind + ' 附件缺失或为空 · ' + file);
    if (js && source.size > 500 * 1024) throw Error('自定义 JS 超过 500 KiB');
    if (kind === 'Logo' && source.size > 1024 * 1024) throw Error('Logo 超过 1 MiB');
    const bytes = await source.arrayBuffer().catch(() => null);
    if (!bytes || bytes.byteLength !== source.size) throw Error('附件读取失败，请重新选择目录 · ' + file);
    hashes.push(await hash(bytes));
    const type = typeof ref.type === 'string' && ref.type ? ref.type : source.type;
    return new File([bytes], name, { type, lastModified: ref.lastModified || source.lastModified });
  }
  const logos = refs.storeLinkLogos ?? [];
  if (!Array.isArray(logos)) throw Error('商店 Logo 清单无效');
  const assets = {
    loadingImage: await attachment(refs.loadingImage, '加载图'),
    kwaiLoadingImage: await attachment(refs.kwaiLoadingImage, '快手加载图'),
    customJsFile:
      doc.engine !== 'html' && doc.config.enableCustomJs === true
        ? await attachment(refs.customJsFile, 'JS')
        : null,
    storeLinkLogos: [],
  };
  for (const logo of logos) assets.storeLinkLogos.push(await attachment(logo, 'Logo'));
  const digest = await hash(encode(JSON.stringify([doc, hashes])));
  return {
    id: doc.id,
    name: doc.name,
    engine: doc.engine,
    updatedAt: doc.updatedAt,
    config: doc.config,
    assets,
    digest,
  };
}
