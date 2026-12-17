import { openZip, safePath, portablePath, makeZip, hash, encode, textDecoder, limits } from './zip.js';

export const kinds = {
  model: '3D 模型',
  effect: '特效',
  spine: 'Spine',
  image: '2D 图片',
  motion: '动画片段',
  audio: '音频',
  video: '视频',
  settlement: '结算界面',
  hud: 'HUD',
  guide: '引导 UI',
  ui: '组合与图标',
  case: '玩法经验',
  card: '知识卡',
  workflow: '工作流',
  module: '来源模块',
  script: '脚本',
  scene: '场景与预制体',
  sdk: 'SDK',
  doc: '文档与证据',
  file: '其他文件',
};
export const states = {
  current: '当前来源',
  reference: '参考',
  candidate: '待复核',
  blocked: '拒用',
  missing: '仅索引',
};
export const categories = [
  ['资源', ['model', 'effect', 'spine', 'image', 'motion', 'audio', 'video']],
  ['组合界面', ['settlement', 'hud', 'guide', 'ui']],
  ['项目知识', ['case', 'card', 'workflow', 'module', 'script', 'scene', 'sdk', 'doc', 'file']],
];
export const newID = () =>
  'lib-' + (crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'));
export const validID = (value) =>
  typeof value === 'string' && /^[a-zA-Z0-9_-][A-Za-z0-9_.:-]{0,159}$/.test(value);
export const bytesLabel = (size) =>
  size < 1024
    ? size + ' B'
    : size < 1048576
      ? (size / 1024).toFixed(1) + ' KB'
      : (size / 1048576).toFixed(1) + ' MB';
export const extOf = (path) => path.split('/').at(-1).split('.').at(-1).toLowerCase();
export const nameOf = (path) => path.split('/').at(-1);
export const blocked = (row, lib) =>
  ['blocked', 'missing'].includes(row?.state) || !!lib?.restricted.has(row?.id);
export function fileKind(path) {
  const ext = extOf(path);
  if (/^(png|webp|gif|jpg|jpeg|bmp|avif)$/.test(ext)) return 'image';
  if (/^(fbx|glb|gltf|obj)$/.test(ext)) return 'model';
  if (/^(mp4|webm|mov|m4v)$/.test(ext)) return 'video';
  if (/^(wav|aac|ogg|mp3|flac|m4a|opus)$/.test(ext)) return 'audio';
  if (/^(anim|clip)$/.test(ext)) return 'motion';
  if (/^(shader|effect|frag|vert|mtl|glsl|plist|particle)$/.test(ext)) return 'effect';
  if (/^(scene|prefab)$/.test(ext))
    return ext === 'prefab' && /fx|particle|特效|effect/i.test(path) ? 'effect' : 'scene';
  if (/^(md|txt|rst|yaml|csv|yml)$/.test(ext)) return 'doc';
  if (/^(js|ts|mjs|cjs|lua|cs|tsx|html?|css|py)$/.test(ext))
    return /sdk|mraid|playcools/i.test(path) ? 'sdk' : 'script';
  return 'file';
}
export function mediaType(path) {
  const ext = extOf(path);
  const kinds = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    bmp: 'image/bmp',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    opus: 'audio/ogg',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    m4v: 'video/mp4',
  };
  return Object.hasOwn(kinds, ext) ? kinds[ext] : 'application/octet-stream';
}
const ensure = (test, message) => {
  if (!test) throw Error(message);
};
const text = (t) => typeof t === 'string' && !!t.trim();
function unique(list, key) {
  ensure(Array.isArray(list) && list.length <= limits.files, key + ' 数量不符合要求');
  const map = new Map();
  for (const item of list) {
    ensure(validID(item?.id) && item.id !== '__proto__' && !map.has(item.id), key + ' 的 ID 无效或重复');
    map.set(item.id, item);
  }
  return map;
}
export function validate(doc) {
  ensure(
    doc?.format === 'playable-knowledge' && doc.version === 1 && validID(doc.id) && text(doc.name),
    '需要 playable-knowledge v1 知识库',
  );
  const projects = unique(doc.projects, '项目'),
    files = unique(doc.files, '文件'),
    entries = unique(doc.entries, '条目');
  const hashes = new Map();
  let total = 0;
  for (const p of projects.values()) ensure(text(p.name), '缺少项目名');
  for (const f of files.values()) {
    safePath(f.path);
    ensure(projects.has(f.project), '文件缺少来源项目');
    if (f.links) ensure(Array.isArray(f.links) && f.links.every((id) => files.has(id)), '缺少文件依赖');
    if (f.state) ensure(Object.hasOwn(states, f.state), '文件状态无效');
    if (f.missing) continue;
    ensure(
      typeof f.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(f.sha256) &&
        Number.isInteger(f.size) &&
        f.size >= 0 &&
        f.size <= limits.file,
      '文件大小或摘要无效 · ' + f.path,
    );
    ensure(!hashes.has(f.sha256) || hashes.get(f.sha256) === f.size, '相同指纹的数据大小有差异');
    if (!hashes.has(f.sha256)) total += f.size;
    hashes.set(f.sha256, f.size);
  }
  ensure(total <= limits.total, '知识库超过 1 GiB，请按项目拆分');
  for (const item of entries.values()) {
    ensure(
      projects.has(item.project) && Object.hasOwn(kinds, item.kind) && text(item.title),
      '条目分类、标题或来源错误',
    );
    for (const key of ['tags', 'files', 'members'])
      if (item[key] != null)
        ensure(Array.isArray(item[key]) && item[key].every((t) => typeof t === 'string'), '条目内含错误列表');
    if (item.state) ensure(Object.hasOwn(states, item.state), '条目状态无效');
    if (item.case?.card != null) ensure(typeof item.case.card === 'string', '案例来源格式无效');
    if (item.summary != null) ensure(typeof item.summary === 'string', '条目说明格式无效');
    if (item.manualGroup)
      ensure(Array.isArray(item.members) && item.members.length >= 2, '组合需要至少两个条目');
    const p = item.preview || {};
    if (p.warnings) ensure(Array.isArray(p.warnings), '预览警告列表无效');
    if (item.module?.primary) ensure(Array.isArray(item.module.primary), '模块记录无效');
    let refs = [item.file, item.thumb, ...(item.files || [])];
    if (p.type === 'spine') {
      ensure(['3.8', '4.2'].includes(p.version) || typeof p.version === 'string', '缺少骨骼版本');
      ensure(
        Array.isArray(p.pages) &&
          p.pages.length <= 64 &&
          p.pages.every((r) => text(r?.name) && files.has(r.file)),
        '纹理页记录无效',
      );
      refs.push(p.atlas, ...p.pages.map((r) => r.file));
    }
    if (p.type === 'layout') {
      ensure(
        Array.isArray(p.area) &&
          p.area.length === 4 &&
          p.area.every(Number.isFinite) &&
          p.area[2] > 0 &&
          p.area[3] > 0,
        '无效的组合尺寸',
      );
      ensure(Array.isArray(p.layers) && p.layers.length <= 500, '无效的图层数量');
      for (const layer of p.layers) {
        ensure([layer.x, layer.y, layer.w, layer.h].every(Number.isFinite), '组合图层坐标无效');
        if (layer.skeleton) ensure(entries.get(layer.skeleton)?.preview?.type === 'spine', '组合缺少 Spine');
        refs.push(layer.file);
      }
    }
    if (p.type === 'particle') {
      ensure(Array.isArray(p.emitters) && p.emitters.length <= 128, '发射器数据无效');
      for (const e of p.emitters) refs.push(e.texture?.file);
    }
    if (p.type === 'clip') {
      ensure(Array.isArray(p.tracks) && p.tracks.length <= 2048, '动画数据无效');
      for (const t of p.tracks) for (const r of t.frames || []) refs.push(r?.file);
    }
    ensure(
      refs.every((id) => !id || files.has(id)) && (item.members || []).every((id) => entries.has(id)),
      '组合或文件依赖不完整 · ' + item.title,
    );
  }
  return { projects, files, entries, hashes, total };
}
export function references(e) {
  const files = new Set([e.file, e.thumb, ...(e.files || [])].filter(Boolean)),
    entries = new Set(e.members || []);
  const p = e.preview || {};
  const add = (id) => {
    if (id) files.add(id);
  };
  if (p.type === 'layout')
    for (const layer of p.layers) {
      add(layer.file);
      if (layer.skeleton) entries.add(layer.skeleton);
    }
  if (p.type === 'spine') {
    add(p.atlas);
    for (const page of p.pages) add(page.file);
  }
  if (p.type === 'clip') for (const track of p.tracks) for (const f of track.frames || []) add(f?.file);
  if (p.type === 'particle') for (const emitter of p.emitters) add(emitter.texture?.file);
  return { files, entries };
}

// Propagate missing and restricted sources through arbitrary cycles just once.
// Keep the reason separate from the source's recorded review state.
function dependencyRestrictions({ entries, files }) {
  const reverse = new Map(),
    bad = new Map();
  function link(dep, owner) {
    if (!reverse.has(dep)) reverse.set(dep, new Set());
    reverse.get(dep).add(owner);
  }
  for (const f of files.values()) {
    if (f.missing || blocked(f)) bad.set('f' + f.id, (f.missing || states[f.state]) + ' · ' + f.path);
    for (const ref of f.links || []) link('f' + ref, 'f' + f.id);
  }
  for (const row of entries.values()) {
    if (blocked(row)) bad.set('e' + row.id, states[row.state] + ' · ' + row.title);
    const refs = references(row);
    for (const file of refs.files) link('f' + file, 'e' + row.id);
    for (const entry of refs.entries) link('e' + entry, 'e' + row.id);
  }
  for (const [key, reason] of bad)
    for (const next of reverse.get(key) || []) if (!bad.has(next)) bad.set(next, reason);
  return new Map([...bad].filter(([k]) => k[0] === 'e').map(([k, v]) => [k.slice(1), v]));
}
export function makeLibrary(doc, read, original) {
  const maps = validate(doc);
  const cache = new Map();
  let used = 0;
  async function data(id) {
    const file = maps.files.get(id);
    if (!file || file.missing) throw Error(file?.missing || '未找到对应资源');
    const key = file.sha256;
    if (cache.has(key)) return cache.get(key);
    const pending = (async () => {
      const bytes = await read(key);
      if (bytes.length !== file.size || (await hash(bytes)) !== key)
        throw Error('原件校验失败 · ' + file.path);
      return bytes;
    })();
    if (file.size <= 8 * 1048576) {
      while (cache.size && (used + file.size > 32 * 1048576 || cache.size >= 240)) {
        const k = cache.keys().next().value;
        used -= maps.hashes.get(k);
        cache.delete(k);
      }
      cache.set(key, pending);
      used += file.size;
    }
    try {
      return await pending;
    } catch (err) {
      if (cache.delete(key)) used -= file.size;
      throw err;
    }
  }
  return { doc, ...maps, data, read, original, restricted: dependencyRestrictions(maps) };
}

export async function libraryFromZip(blob, progress) {
  const zip = await openZip(blob);
  const meta = zip.members.get('knowledge.json');
  ensure(meta && meta.bytes <= limits.manifest, '找不到有效的 knowledge.json。源项目请使用「分析项目」。');
  const doc = JSON.parse(textDecoder.decode(await zip.get('knowledge.json')));
  const library = makeLibrary(doc, (sha) => zip.get('blobs/' + sha), blob);
  let count = 0;
  for (const [name, r] of zip.members)
    if (name.startsWith('blobs/')) {
      ensure(library.hashes.get(name.slice(6)) === r.bytes, '文件摘要或大小与目录不符');
      count++;
    } else ensure(name === 'knowledge.json', '压缩包中发现未登记内容');
  ensure(count === library.hashes.size, '知识库缺少已登记数据');
  // Logical file order can be unrelated to physical ZIP offsets. Walking
  // by offset keeps adjacent small files on the same bounded cache pages.
  library.order = [...library.hashes].sort(
    ([a], [b]) => zip.members.get('blobs/' + a).at - zip.members.get('blobs/' + b).at,
  );
  if (progress) await verifyAll(library, progress);
  return library;
}

export async function verifyAll(lib, progress = () => {}) {
  const n = lib.hashes.size;
  let done = 0;
  async function verify(key, size) {
    const bytes = await lib.read(key);
    if (bytes.length !== size || (await hash(bytes)) !== key)
      throw Error('资源指纹校验失败 · ' + key.slice(0, 16));
    if (++done % 50 === 0 || done === n) progress(done, n);
  }
  let bytes = 0,
    group = [];
  for (const [key, size] of lib.order || lib.hashes) {
    if (group.length && (bytes + size > 8 * 1048576 || group.length >= 8)) {
      await Promise.all(group);
      group = [];
      bytes = 0;
    }
    bytes += size;
    group.push(verify(key, size));
  }
  await Promise.all(group);
  return done;
}

// Compute transitive closure iteratively so mutually referencing Cocos nodes
// cannot accidentally recurse forever or lose their metadata.
export function subset(lib, ids, { name, id, engine, whole = false, hidden = new Set() } = {}) {
  const entryIDs = new Set(),
    fileIDs = new Set(),
    projectIDs = new Set(),
    pending = [...ids];
  const add = (fid) => {
    if (fid && lib.files.has(fid)) fileIDs.add(fid);
  };
  while (pending.length) {
    const key = pending.pop();
    if (entryIDs.has(key)) continue;
    const e = lib.entries.get(key);
    if (!e) throw Error('找不到选中条目');
    if (!whole && blocked(e, lib)) throw Error('选区含拒用或缺件记录，请先移出 · ' + e.title);
    entryIDs.add(key);
    projectIDs.add(e.project);
    const refs = references(e);
    for (const child of refs.entries) pending.push(child);
    for (const fid of refs.files) add(fid);
  }
  if (whole && !hidden.size) for (const fid of lib.files.keys()) add(fid);
  for (const fid of fileIDs) {
    const file = lib.files.get(fid);
    if (!whole && (file.missing || blocked(file))) throw Error('资源依赖受限 · ' + file.path);
    projectIDs.add(file.project);
    for (const linked of file.links || []) add(linked);
  }
  const d = lib.doc;
  const entries = d.entries.filter((e) => entryIDs.has(e.id));
  return {
    format: d.format,
    version: 1,
    id: id || newID(),
    name: name || d.name + ' · 选型',
    engine: engine || d.engine || 'mixed',
    projects: d.projects.filter((p) => projectIDs.has(p.id) || whole),
    files: d.files.filter((f) => fileIDs.has(f.id)),
    entries,
    provenance: whole
      ? d.provenance
      : { library: d.id, sourceName: d.name, revision: d.provenance?.revision, rights: d.provenance?.rights },
    ...(whole && !hidden.size && d.policy ? { policy: d.policy } : {}),
  };
}

export function selectionReport(lib, ids) {
  const d = subset(lib, ids);
  return {
    format: 'playable-knowledge-selection',
    version: 1,
    library: lib.doc.id,
    name: lib.doc.name,
    revision: lib.doc.provenance?.revision,
    selected: [...ids].map((id) => {
      const item = lib.entries.get(id);
      return {
        id,
        title: item.title,
        kind: item.kind,
        project: item.project,
        state: item.state,
        summary: item.summary,
        file: item.file,
        members: item.members,
        tags: item.tags,
        userNote: item.userNote,
      };
    }),
    projects: d.projects,
    files: d.files.map(({ id, path, project, sha256, size, state, uuid }) => ({
      id,
      path,
      project,
      sha256,
      size,
      state,
      uuid,
    })),
  };
}

export async function pack(doc, read, progress = () => {}) {
  const { hashes } = validate(doc);
  const zip = makeZip();
  const manifest = encode(JSON.stringify(doc));
  ensure(manifest.length <= limits.manifest, '知识库索引过大');
  zip.add('knowledge.json', manifest, true);
  let i = 0;
  for (const [key, size] of hashes) {
    const bytes = await read(key);
    ensure(bytes.length === size && (await hash(bytes)) === key, '导出前资源校验失败');
    zip.add(
      'blobs/' + key,
      bytes,
      bytes.length < 3 * 1048576 && bytes.length > 96 && (bytes[0] === 123 || bytes[0] === 91),
    );
    if (++i % 40 === 0 || i === hashes.size) progress(i, hashes.size);
  }
  return zip.finish();
}

export async function sourceZip(lib, ids, progress = () => {}) {
  const report = selectionReport(lib, ids);
  const zip = makeZip(),
    names = new Set();
  let i = 0;
  for (const f of report.files) {
    const target = portablePath(f.project.replaceAll(':', '_') + '/' + f.path);
    if (names.has(target.toLowerCase())) throw Error('文件名冲突，请分别导出 · ' + f.path);
    names.add(target.toLowerCase());
    f.output = target;
    zip.add(target, await lib.data(f.id));
    if (++i % 30 === 0 || i === report.files.length) progress(i, report.files.length);
  }
  zip.add('selection.json', encode(JSON.stringify(report, null, 2)), true);
  return zip.finish();
}
