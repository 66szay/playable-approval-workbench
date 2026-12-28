import { uid } from '../host/bridge.js';
import { hash, encode, limits, portablePath } from '../knowledge/zip.js';

// Only the manifest is mutable. All file references are digests of original bytes,
// never a display name, directory position, URL, or sandbox-instrumented HTML.
export const FORMAT = 'playable-workbench-project';
export const engines = { auto: '待定', html: '轻量 HTML', 'team-html': '团队 HTML', cocos: 'Cocos Creator' };
export const now = () => new Date().toISOString();
export const checksum = /^[a-f0-9]{64}$/;
export const thumbnailLimit = 12 * 1024;
export const htmlText = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
export const short = (s) => s.slice(0, 12);
export const number = (v) => '#' + String(v.seq).padStart(4, '0');
export const bytesText = (size) =>
  size < 1024
    ? size + ' B'
    : size < 1048576
      ? (size / 1024).toFixed(1) + ' KiB'
      : (size / 1048576).toFixed(2) + ' MiB';

function required(value, label, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw Error(label + '不能为空，最多 ' + max + ' 个字符');
  return value.trim();
}
export function project({ name, engine = 'auto', source = '', brief = '' }) {
  const at = now();
  return {
    format: FORMAT,
    schemaVersion: 1,
    id: uid(),
    name: required(name, '工程名'),
    engine,
    source,
    brief,
    generation: 0,
    createdAt: at,
    updatedAt: at,
    archived: false,
    current: null,
    versions: [],
    drafts: [],
    deliveries: [],
    records: [],
    log: [],
  };
}
export function logEvent(doc, text, versionId = null) {
  doc.log.push({ at: now(), text, versionId });
}
export const versionOf = (doc, id) => doc.versions.find((v) => v.id === id);
export function locate(doc, packageId) {
  for (const version of doc.versions) {
    const item = version.packages.find((f) => f.id === packageId);
    if (item) return { version, item };
  }
  throw Error('找不到工程中的包体');
}
export function ancestors(doc, entry) {
  const map = new Map(doc.versions.map((v) => [v.id, v]));
  const seen = new Set([entry.id]),
    list = [];
  let next = entry;
  while (next.parentId) {
    next = map.get(next.parentId);
    if (!next || seen.has(next.id)) throw Error('父版本不存在或形成循环');
    seen.add(next.id);
    list.push(next);
  }
  return list;
}
export function setParent(doc, entry, parentId, reason, root = false) {
  if (!doc.versions.includes(entry)) throw Error('该版本不属于此工程');
  const before = entry.parentId;
  const explain = required(reason, '修订原因', 500);
  const proposed = { ...entry, parentId };
  ancestors(doc, proposed);
  entry.parentId = parentId;
  entry.origin = parentId ? 'confirmed' : root ? 'root' : 'unknown';
  const label = (id) => (id ? number(versionOf(doc, id)) : '无父版');
  logEvent(
    doc,
    number(entry) + ' 来源修订 · ' + label(before) + ' → ' + label(parentId) + ' · ' + explain,
    entry.id,
  );
}
export function suggestBranch(doc, base) {
  if (!base) return '主线';
  if (!doc.versions.some((v) => v.parentId === base.id && v.branch === base.branch)) return base.branch;
  const existing = new Set(doc.versions.map((v) => v.branch));
  for (let i = 1; ; i++) if (!existing.has('试验 ' + i)) return '试验 ' + i;
}
export function orderedTree(doc) {
  // The manifest already follows registration order. Only a corrected parent
  // link can require delaying a row until its source has been displayed.
  const rows = new Map(),
    waiting = new Map(),
    continued = new Set(),
    stack = [...doc.versions].reverse();
  while (stack.length) {
    const v = stack.pop();
    const parent = rows.get(v.parentId);
    if (v.parentId !== null && !parent) {
      if (!waiting.has(v.parentId)) waiting.set(v.parentId, []);
      waiting.get(v.parentId).push(v);
      continue;
    }
    const fork = !!parent && (v.branch !== parent.v.branch || continued.has(v.parentId));
    if (parent && !fork) continued.add(v.parentId);
    rows.set(v.id, { v, depth: (parent?.depth ?? 0) + Number(fork), fork });
    const children = waiting.get(v.id);
    if (children) for (const child of children.reverse()) stack.push(child);
  }
  if (rows.size !== doc.versions.length) throw Error('版本关系存在循环或缺失');
  return [...rows.values()];
}
export async function putContent(blobs, data) {
  const bytes = typeof data === 'string' ? encode(data) : data;
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > limits.file)
    throw Error('文件为空或超出单文件限制');
  const sha256 = await hash(bytes);
  if (!blobs.has(sha256)) blobs.set(sha256, new Blob([bytes]));
  return { sha256, size: bytes.length };
}
export function addVersion(doc, info, files, activate = true) {
  if (!files.length) throw Error('请至少选择一份试玩');
  const parentId = info.parentId || null;
  const parent = parentId ? versionOf(doc, parentId) : null;
  if (parentId && !parent) throw Error('所选基线不存在');
  const version = {
    id: uid(),
    seq: doc.versions.length + 1,
    at: now(),
    title: required(info.title, '版本名称'),
    note: info.note?.trim() || '',
    branch: required(info.branch || parent?.branch || '主线', '分支名', 64),
    parentId,
    origin: parent ? 'confirmed' : info.unknown ? 'unknown' : 'root',
    source: info.source?.trim() || '',
    author: info.author?.trim() || '',
    kind: info.kind || 'import',
    packages: files.map((file) => ({
      id: uid(),
      name: required(file.name, '包体文件名', 255),
      sha256: file.sha256,
      size: file.size,
      paths: [...new Set(file.paths || [])],
      spec: file.spec || '',
      inputs: file.inputs || [],
    })),
  };
  doc.versions.push(version);
  if (activate || !doc.current) doc.current = version.packages[0].id;
  logEvent(
    doc,
    '登记 ' + number(version) + ' · ' + version.title + ' · ' + version.packages.length + ' 份包体',
    version.id,
  );
  return version;
}
export function restoreVersion(doc, old, current, note) {
  const restored = addVersion(
    doc,
    {
      title: ('恢复 · ' + old.title).slice(0, 120),
      branch: current.branch,
      parentId: current.id,
      kind: 'restore',
      source: old.source,
      note: '取自 ' + number(old) + ' · ' + old.title + '。' + note,
    },
    old.packages.map((f) => ({ ...f, inputs: [f.id] })),
  );
  restored.restoredFrom = old.id;
  return restored;
}

export function versionSummary(doc, v) {
  if (v.note.trim()) return v.note.trim();
  const parent = versionOf(doc, v.parentId);
  const size = bytesText(v.packages.reduce((sum, f) => sum + f.size, 0));
  const caption = v.packages.length === 1 ? v.packages[0].name : v.packages.length + ' 份试玩';
  const source =
    v.kind === 'branch' && parent ? '从 ' + number(parent) + ' 创建分支' :
    v.kind === 'starter' ? '内置演示页' :
    v.kind === 'detected' ? '自动收录' :
    v.kind === 'git' ? 'Git 提交' :
    v.kind === 'script' ? '脚本构建' :
    v.kind === 'edit' && parent ? '基于 ' + number(parent) + ' 保存' : '导入版本';
  return [source, caption, size].join(' · ');
}

// A share is a fresh portable project, scoped to one immutable version. Never
// serialize unrelated branches, local paths, drafts, or review records.
export function shareVersion(doc, v) {
  const shared = project({ name: doc.name, engine: doc.engine });
  addVersion(
    shared,
    { title: v.title, branch: v.branch, note: versionSummary(doc, v), source: '分享自 ' + number(v) },
    v.packages.map(({ name, sha256, size, spec }) => ({ name, sha256, size, spec })),
  );
  for (const { sha256 } of v.packages) {
    const image = doc.thumbnails?.[sha256];
    if (image) (shared.thumbnails ??= {})[sha256] = image;
  }
  return shared;
}
export function deliveryItems(doc, ids) {
  const used = new Set();
  const items = Array.from(new Set(ids), (packageId) => {
    const { item, version } = locate(doc, packageId);
    const raw = portablePath(item.name.replace(/[\\/:]/g, '_'))
      .replace(/\.html?$/i, '')
      .slice(0, 128);
    let name = raw + '.html';
    for (let i = 1; used.has(name.toLowerCase()); i++)
      name = raw + '-' + number(version).slice(1) + '-' + i + '.html';
    used.add(name.toLowerCase());
    return { packageId, versionId: version.id, sha256: item.sha256, size: item.size, name };
  });
  if (!items.length) throw Error('请勾选交付包体');
  return items;
}
export function createDelivery(doc, ids, title, note = '') {
  const items = deliveryItems(doc, ids);
  const entry = {
    id: uid(),
    seq: doc.deliveries.length + 1,
    at: now(),
    projectName: doc.name,
    title: required(title, '交付名称'),
    note,
    items,
  };
  doc.deliveries.push(entry);
  logEvent(
    doc,
    '冻结交付 D' + String(entry.seq).padStart(3, '0') + ' · ' + entry.title + ' · ' + items.length + ' 份',
  );
  return entry;
}
export function contents(doc) {
  const result = new Map();
  for (const f of [
    ...doc.versions.flatMap((v) => v.packages),
    ...doc.drafts,
    ...doc.records,
    ...doc.log.filter((e) => e.file).map((e) => e.file),
    ...doc.records.filter((r) => r.preview).map((r) => r.preview),
  ]) {
    if (
      !checksum.test(f.sha256) ||
      !Number.isSafeInteger(f.size) ||
      f.size <= 0 ||
      f.size > limits.file ||
      (result.has(f.sha256) && result.get(f.sha256) !== f.size)
    )
      throw Error('文件摘要或大小无效');
    result.set(f.sha256, f.size);
  }
  return result;
}

// Validate even local copies. A folder can be edited independently of the browser.
export function validate(doc) {
  const invalid = (why = '字段无效') => {
    throw Error('工程清单不完整 · ' + why);
  };
  if (doc?.format !== FORMAT || doc.schemaVersion !== 1) invalid('无法识别工程格式或版本');
  const ids = new Set();
  const checkId = (id) => {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(id) || ids.has(id)) invalid('标识无效或重复');
    ids.add(id);
  };
  checkId(doc.id);
  required(doc.name, '工程名');
  if (
    !Object.hasOwn(engines, doc.engine) ||
    !Number.isSafeInteger(doc.generation) ||
    doc.generation < 0 ||
    typeof doc.archived !== 'boolean' ||
    ![doc.versions, doc.log, doc.deliveries, doc.records, doc.drafts].every(Array.isArray)
  )
    invalid();
  const text = (...values) => {
    if (!values.every((v) => typeof v === 'string')) invalid('文本字段无效');
  };
  text(doc.createdAt, doc.updatedAt, doc.brief, doc.source);
  if (doc.gitDisabled !== undefined && typeof doc.gitDisabled !== 'boolean') invalid('Git 联动设置');
  const files = new Map(),
    versions = new Set();
  for (const [index, v] of doc.versions.entries()) {
    checkId(v.id);
    versions.add(v.id);
    required(v.title, '版本名称');
    required(v.branch, '分支名', 64);
    text(v.at, v.note, v.source, v.author, v.kind);
    for (const hash of [v.gitCommit, v.gitOrigin])
      if (hash !== undefined && (typeof hash !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)))
        invalid('Git 提交号');
    if (v.starred !== undefined && typeof v.starred !== 'boolean') invalid('版本星标');
    if (
      v.seq !== index + 1 ||
      !Array.isArray(v.packages) ||
      !v.packages.length ||
      !['root', 'unknown', 'confirmed'].includes(v.origin) ||
      (v.origin === 'confirmed') !== !!v.parentId
    )
      invalid('版本序号或来源');
    for (const f of v.packages) {
      checkId(f.id);
      required(f.name, '包体文件名', 255);
      if (
        !/\.html?$/i.test(f.name) ||
        /[\\/\x00-\x1f]/.test(f.name) ||
        !Array.isArray(f.paths) ||
        !Array.isArray(f.inputs)
      )
        invalid('包体路径');
      text(f.spec);
      for (const path of f.paths) text(path);
      for (const upstream of f.inputs) if (!files.has(upstream)) invalid('输入包体不存在');
      files.set(f.id, { v, f });
    }
  }
  orderedTree(doc);
  if (doc.thumbnails !== undefined) {
    if (!doc.thumbnails || typeof doc.thumbnails !== 'object' || Array.isArray(doc.thumbnails))
      invalid('预览图格式');
    const hashes = new Set([...files.values()].map(({ f }) => f.sha256));
    for (const [digest, image] of Object.entries(doc.thumbnails)) {
      if (
        !hashes.has(digest) ||
        typeof image !== 'string' ||
        image.length > thumbnailLimit ||
        !/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(image)
      )
        invalid('预览图与包体不匹配');
    }
  }
  for (const v of doc.versions) if (v.restoredFrom && !versions.has(v.restoredFrom)) invalid('恢复来源');
  if (files.size ? !files.has(doc.current) : doc.current !== null) invalid('工作基线');
  const drafts = new Set();
  for (const d of doc.drafts) {
    if (!files.has(d.packageId) || drafts.has(d.packageId)) invalid('草稿来源');
    text(d.at);
    drafts.add(d.packageId);
  }
  for (const r of doc.records) {
    checkId(r.id);
    if (r.preview && !['session', 'review'].includes(r.kind)) invalid('原件审批不可引用草稿');
    const ref = files.get(r.packageId);
    if (!ref || ref.v.id !== r.versionId || ref.f.sha256 !== r.subject) invalid('记录引用的包体不匹配');
    text(r.name, r.kind, r.at, r.label);
  }
  for (const [index, d] of doc.deliveries.entries()) {
    checkId(d.id);
    text(d.at, d.note);
    required(d.title, '交付名称');
    if (d.seq !== index + 1 || !Array.isArray(d.items) || !d.items.length) invalid('交付单');
    const names = new Set();
    for (const i of d.items) {
      const ref = files.get(i.packageId);
      if (
        !ref ||
        ref.v.id !== i.versionId ||
        ref.f.sha256 !== i.sha256 ||
        ref.f.size !== i.size ||
        typeof i.name !== 'string' ||
        !/^[^\\/:]+\.html$/i.test(i.name) ||
        portablePath(i.name) !== i.name ||
        names.has(i.name.toLowerCase())
      )
        invalid('交付文件与原件不匹配');
      names.add(i.name.toLowerCase());
    }
  }
  for (const event of doc.log) {
    text(event.at, event.text);
    if (event.file) {
      checkId(event.id);
      text(event.file.name);
      if (!/^[^\\/:]+\.html?$/i.test(event.file.name) || !versions.has(event.versionId))
        invalid('导出文件引用');
    }
  }
  contents(doc);
  return doc;
}
