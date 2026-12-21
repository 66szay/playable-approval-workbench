import { hash, textDecoder } from '../knowledge/zip.js';

// A directory grants access to more than just presets. Only read matching files
// at its top level. Explicit file picks can use a custom JSON filename.
const readers = new WeakMap();
const presetName = /_打包预设\.json$/i;
const localSettings = /^\.(?:web-game-pack|osupload)\.local\.json$/i;
const leaf = (name) => name && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name);
const migration = '旧版分目录预设需先从打包工具重新导出为含附件的 *_打包预设.json 单文件。';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Extract only presentation metadata. Never load attachments, scripts or URLs.
// The binary file, including unknown settings and any BOM, is sent unchanged.
function preview(bytes, filename) {
  let doc;
  try {
    doc = JSON.parse(textDecoder.decode(bytes));
  } catch {
    throw Error('无法解析预设，请选择 UTF-8 JSON 文件。');
  }
  if (doc?.config && doc.schemaVersion === 1) throw Error(migration);
  if (doc?.format !== 'osupload-forward-preset' && !Array.isArray(doc?.channels))
    throw Error('请选择打包预设 JSON 文件。');
  const engine = text(doc.engine) || 'universal';
  if (!['universal', 'html', 'cocos', 'unity'].includes(engine)) throw Error('不支持的预设引擎');
  const item = {
    id: text(doc.id) || filename,
    name: text(doc.name) || filename.replace(/(?:_打包预设)?\.json$/i, ''),
    engine,
    updatedAt: text(doc.updatedAt),
    filename,
  };
  const groups = Array.isArray(doc.storeLinks?.groups) ? doc.storeLinks.groups : [];
  const asset = (name) => (text(name) ? { name: text(name) } : null);
  const config = {
    selectedChannels: Array.isArray(doc.channels) ? doc.channels.map(text).filter(Boolean) : [],
    orientation: text(doc.orientation),
    compressionFormat: text(doc.compressionFormat),
    compressImages: doc.compressImages === true,
    compressQuality: Number.isFinite(doc.compressQuality) ? doc.compressQuality : '—',
    enableCustomJs: doc.enableCustomJs === true,
    storeLinks: {
      groups: groups.map((group) => ({
        language: text(group?.language),
        iosLink: text(group?.iosLink) ? '已设置' : '',
        androidLink: text(group?.androidLink) ? '已设置' : '',
      })),
    },
  };
  const assets = {
    storeLinkLogos: groups.map((group) => asset(group?.logoName)),
    loadingImage: asset(doc.loadingImage?.name),
    kwaiLoadingImage: asset(doc.kwaiLoadingImage?.name),
    customJsFile: asset(doc.customJsFile?.name),
  };
  return { item, config, assets };
}

async function snapshot(read) {
  try {
    const source = await read();
    const bytes = await source.arrayBuffer();
    return { source, bytes, digest: await hash(bytes) };
  } catch {
    throw Error('预设读取失败，请重新选择文件或授权目录。');
  }
}

export async function scanPresets(source) {
  const byId = new Map(),
    errors = [];
  async function visit(filename, read) {
    if (!leaf(filename) || !/\.json$/i.test(filename) || localSettings.test(filename)) {
      errors.push('请选择打包预设 JSON 文件，不能使用账号配置。');
      return;
    }
    try {
      const { bytes, digest } = await snapshot(read);
      const data = preview(bytes, filename);
      const { item } = data;
      if (byId.has(item.id)) {
        byId.set(item.id, null);
        throw Error('预设 ID 重复，请单独选择要使用的预设文件。');
      }
      readers.set(item, { read, digest, data });
      byId.set(item.id, item);
    } catch (e) {
      errors.push(filename + ' · ' + e.message);
    }
  }
  if (source?.kind === 'directory') {
    try {
      for await (const [name, entry] of source.entries()) {
        if (entry.kind === 'file' && presetName.test(name))
          await visit(name, async () => (await source.getFileHandle(name)).getFile());
      }
    } catch {
      throw Error('无法读取预设目录，请重新授权。');
    }
  } else {
    for (const file of source || []) {
      if (file.webkitRelativePath) {
        const parts = file.webkitRelativePath.split('/');
        if (parts.length !== 2 || !leaf(parts[0]) || parts[1] !== file.name || !presetName.test(file.name))
          continue;
      }
      await visit(file.name, () => file);
    }
  }
  const items = [...byId.values()].filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!items.length && !errors.length) errors.push('当前目录未找到 *_打包预设.json。' + migration);
  return { items, errors };
}

export async function readPreset(item) {
  const reader = readers.get(item);
  if (!reader) throw Error('请重新选择预设文件');
  const { source, bytes, digest } = await snapshot(reader.read);
  if (digest !== reader.digest) {
    const data = preview(bytes, item.filename);
    if (['id', 'name', 'engine'].some((key) => data.item[key] !== item[key]))
      throw Error('预设编号、名称或引擎已变化，请刷新预设。');
    Object.assign(reader, { data, digest });
  }
  // Freeze the selected bytes before queuing a batch. Never send a relative path.
  const file = new File([bytes], item.filename, { type: source.type, lastModified: source.lastModified });
  const { config, assets } = reader.data;
  return { ...item, config, assets, digest, file };
}
