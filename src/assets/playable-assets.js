// A V2 descriptor names a slot in the actual build, never a path to read on the host.
// Older packages still use their inline media literals or the Creator loader archive.
const JSONText = (data) => JSON.stringify(data).replace(/</g, '\\u003c');
const supported = /^(?:image\/|audio\/|model\/gltf-binary$)/i;
export function playableAssets(html) {
  const match = /<script\s+id="pc-playable-assets"\s+type="application\/json"\s*>([\s\S]*?)<\/script\s*>/i.exec(html);
  const slots = new Map(), ids = new Map();
  let doc;
  if (match) {
    doc = JSON.parse(match[1]);
    if (doc?.format !== 'playable-assets' || doc.version !== 1 || !Array.isArray(doc.assets) || doc.assets.length > 10000)
      throw Error('无法读取换皮资产协议，请核对清单格式或版本');
    for (const a of doc.assets) {
      if (typeof a?.id !== 'string' || !a.id || ids.has(a.id) || typeof a.name !== 'string' ||
          !Array.isArray(a.usedBy) || !a.usedBy.every((s) => typeof s === 'string') ||
          !/^[a-f0-9]{64}$/.test(a.sha256) || !Number.isSafeInteger(a.bytes) || a.bytes < 0)
        throw Error('换皮资产清单有无效字段或重复 ID');
      ids.set(a.id, a);
      if (typeof a.slot === 'string' && a.slot) slots.set(a.slot, a);
    }
  }
  const bound = new Map();
  const updates = new Map();
  function bind(asset, key) {
    const descriptor = ids.get(key) || slots.get(key) || slots.get(key.split('.').at(-1));
    if (!descriptor || !supported.test(descriptor.mime) || descriptor.mime !== asset.mime) return;
    if (bound.has(descriptor.id)) throw Error('换皮资产绑定不唯一 · ' + descriptor.id);
    bound.set(descriptor.id, asset.i);
    asset.binding = descriptor;
    asset.name = descriptor.name;
    asset.resource = '__playable__/' + encodeURIComponent(descriptor.id);
    const extension = asset.path.at(-1).split('.').at(-1);
    asset.path = [asset.path[0], encodeURIComponent(descriptor.id) + '.' + extension];
  }
  // File decoding, validation and hashing complete before staging. Rendering stays synchronous,
  // so export, save as version and preview always produce the same bytes for the same changes.
  async function track(asset, url, bytes, digest) {
    if (!asset.binding) return;
    updates.set(url, { bytes: bytes.length, sha256: await digest(bytes) });
  }
  function render(source, changes, newSlots) {
    if (!doc || !changes.size) return source;
    const assets = doc.assets.map((a) => {
      const url = changes.get(bound.get(a.id));
      if (!url) return a;
      const identity = updates.get(url);
      if (!identity) throw Error('换皮资产尚未通过校验 · ' + a.id);
      return { ...a, ...identity, slot: newSlots.get(a.id) ?? a.slot };
    });
    return source.replace(match[0], () => match[0].replace(match[1], () => JSONText({ ...doc, assets })));
  }
  return { bind, track, render, doc };
}

// V2 HTML shares identical payloads. Edit a logical ID independently, splitting its
// data slot only when it was shared. No parsing or evaluation of arbitrary expressions.
export function htmlTable(code, value, newSlots) {
  const prefix = '{const data=', middle = ';const names=', suffix = ';globalThis.PLAYABLE_ASSETS=';
  const begin = code.indexOf(prefix);
  if (begin < 0) return;
  const split = code.indexOf(middle, begin + prefix.length), end = code.indexOf(suffix, split);
  if (split < 0 || end < split) return;
  let data, names;
  try {
    data = JSON.parse(code.slice(begin + prefix.length, split));
    const raw = code.slice(split + middle.length, end);
    names = raw.startsWith('JSON.parse(') ? JSON.parse(JSON.parse(raw.slice(11, -1))) : JSON.parse(raw);
  } catch { return; }
  if (!data || !names || typeof names !== 'object' || typeof data !== 'object') return;
  const table = Object.entries(names);
  if (!table.every(([, key]) => typeof key === 'string' && Object.hasOwn(data, key) && typeof data[key] === 'string')) return;
  const counts = new Map();
  for (const [, key] of table) counts.set(key, (counts.get(key) || 0) + 1);
  const edits = table.map(([id, key]) => ({ id, key, edit: value(data[key], id) }));
  return (changes) => {
    const next = { ...data }, index = { ...names };
    let dirty = false;
    for (const {id, key, edit} of edits) {
      const url = edit?.(changes);
      if (url == null) continue;
      dirty = true;
      let slot = key;
      if (counts.get(key) > 1) {
        slot = 'skin_' + encodeURIComponent(id);
        while (Object.hasOwn(next, slot)) slot += '_';
        index[id] = slot;
        newSlots.set(id, slot);
      }
      next[slot] = url;
    }
    if (!dirty) return null;
    const raw = JSONText(index);
    const namesCode = Object.hasOwn(index, '__proto__') ? 'JSON.parse(' + JSONText(raw) + ')' : raw;
    return code.slice(0, begin) + prefix + JSONText(next) + middle + namesCode + code.slice(end);
  };
}

export function glbLayout(bytes) {
  const bad = (reason) => {
    throw Error('GLB 结构无效 · ' + reason);
  };
  const int = (n) => Number.isSafeInteger(n) && n >= 0;
  const index = (list, i, label) => {
    if (!int(i) || !list?.[i]) bad(label + ' 索引越界');
    return list[i];
  };
  const vector = (v, size) => {
    if (v !== undefined && (!Array.isArray(v) || v.length !== size || !v.every(Number.isFinite)))
      bad('向量长度或数值不正确');
  };
  if (bytes.length < 32 || bytes.length > 8000000) bad('模型长度无效或超过 8 MB');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (i) => dv.getUint32(i, true);
  if (u32(0) !== 0x46546c67 || u32(4) !== 2 || u32(8) !== bytes.length || u32(16) !== 0x4e4f534a)
    bad('请使用 glTF 2.0 二进制模型');
  const end = 20 + u32(12);
  if (end % 4 || bytes.length % 4 || end + 8 > bytes.length || u32(end + 4) !== 0x004e4942 ||
      end + 8 + u32(end) !== bytes.length)
    bad('缺少完整的内嵌 BIN');
  let doc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, end)));
  } catch {
    bad('JSON 数据损坏');
  }
  if (doc?.asset?.version !== '2.0') bad('请使用 glTF 2.0');
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const key of ['buffers', 'bufferViews', 'accessors', 'meshes', 'nodes', 'scenes', 'images',
    'textures', 'materials', 'animations', 'skins']) {
    const rows = doc[key];
    if (rows !== undefined && (!Array.isArray(rows) || !rows.every(record))) bad(key + ' 格式错误');
  }
  const buffer = doc.buffers?.[0];
  if (doc.buffers?.length !== 1 || 'uri' in buffer || !int(buffer.byteLength) || !buffer.byteLength ||
      buffer.byteLength > u32(end) || u32(end) - buffer.byteLength > 3 || doc.images?.some((i) => 'uri' in i))
    bad('请使用自包含的模型');
  if (doc.extensionsRequired !== undefined && (!Array.isArray(doc.extensionsRequired) ||
      doc.extensionsRequired.some((key) => !['KHR_materials_unlit', 'EXT_texture_webp'].includes(key))))
    bad('包含不支持的必需扩展');
  for (const view of doc.bufferViews || []) {
    const offset = view.byteOffset ?? 0, stride = view.byteStride;
    if ((view.buffer ?? 0) !== 0 || !int(view.byteLength) || !view.byteLength || !int(offset) ||
        offset + view.byteLength > buffer.byteLength) bad('bufferView 数据越界');
    if (stride !== undefined && (!int(stride) || stride < 4 || stride > 252 || stride % 4))
      bad('顶点步长无效');
    if (Object.keys(view.extensions || {}).some((name) => name.includes('meshopt'))) bad('请先解码 meshopt');
  }

  // Validate byte spans before reading. Share scans across primitives that reuse accessors.
  const layouts = (doc.accessors || []).map((a) => {
    const view = index(doc.bufferViews, a.bufferView, 'bufferView');
    const unit = ({ 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 })[a.componentType];
    const width = ({ SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 })[a.type];
    const size = unit * width, stride = view.byteStride ?? size, offset = a.byteOffset ?? 0;
    const start = (view.byteOffset ?? 0) + offset;
    if ('sparse' in a || !int(a.componentType) || typeof a.type !== 'string' || !int(size) ||
        !int(a.count) || !a.count || !int(offset) || offset % unit || start % unit ||
        stride < size || offset + (a.count - 1) * stride + size > view.byteLength ||
        ('normalized' in a && typeof a.normalized !== 'boolean')) bad('accessor 越界、未对齐或编码不支持');
    vector(a.min, width);
    vector(a.max, width);
    if (a.min && a.max && a.min.some((v, i) => v > a.max[i])) bad('边界范围无效');
    return { a, start: end + 8 + start, stride, size, unit, view };
  });
  const checked = new Set(), maxima = new Map();
  function attribute(key, name) {
    const { a, start, stride, size } = index(layouts, key, name);
    const float = a.componentType === 5126 && !a.normalized;
    if (['POSITION', 'NORMAL', 'TANGENT'].includes(name)) {
      if (!float || a.type !== (name === 'TANGENT' ? 'VEC4' : 'VEC3')) bad(name + ' 类型无效');
    } else if (/^(COLOR|TEXCOORD)_/.test(name)) {
      const valid = name.startsWith('COLOR') ? ['VEC3', 'VEC4'].includes(a.type) : a.type === 'VEC2';
      if (!valid || !(float || (a.normalized && [5121, 5123].includes(a.componentType)))) bad(name + ' 类型无效');
    }
    if (float && !checked.has(key)) {
      for (let i = 0; i < a.count; i++)
        for (let j = 0; j < size; j += 4)
          if (!Number.isFinite(dv.getFloat32(start + i * stride + j, true))) bad(name + ' 含非有限值');
      checked.add(key);
    }
    return a.count;
  }
  function indices(key, count) {
    const { a, start, unit, view } = index(layouts, key, 'indices');
    if (a.type !== 'SCALAR' || a.normalized || view.byteStride || ![5121, 5123, 5125].includes(a.componentType))
      bad('三角面索引须为无符号整数');
    if (!maxima.has(key)) {
      let max = 0;
      for (let i = 0; i < a.count; i++) {
        const offset = start + i * unit;
        max = Math.max(max, unit === 1 ? dv.getUint8(offset) : unit === 2 ? dv.getUint16(offset, true) : u32(offset));
      }
      if (max === 2 ** (8 * unit) - 1) bad('使用了 WebGL 保留的图元重启值');
      maxima.set(key, max);
    }
    if (maxima.get(key) >= count) bad('三角面索引超出顶点范围');
    return a.count;
  }
  if (!doc.meshes?.length) bad('缺少网格');
  for (const mesh of doc.meshes) {
    if (!Array.isArray(mesh.primitives) || !mesh.primitives.length) bad('缺少图元');
    for (const prim of mesh.primitives) {
      if ((prim?.mode ?? 4) !== 4 || !record(prim?.attributes) || prim.extensions?.KHR_draco_mesh_compression)
        bad('请使用未压缩的三角网格');
      const count = attribute(prim.attributes.POSITION, 'POSITION');
      for (const [name, key] of Object.entries(prim.attributes))
        if (attribute(key, name) !== count) bad('顶点属性数量不一致');
      if (prim.material !== undefined) index(doc.materials, prim.material, 'material');
      if ((prim.indices === undefined ? count : indices(prim.indices, count)) % 3) bad('三角面数据不完整');
    }
  }

  // Check all trees, including disconnected cycles that the default scene does not reach.
  const nodes = doc.nodes || [], parents = new Set();
  for (const node of nodes) {
    if ('mesh' in node) index(doc.meshes, node.mesh, 'mesh');
    if ('matrix' in node && ['translation', 'rotation', 'scale'].some((k) => k in node)) bad('节点变换冲突');
    vector(node.matrix, 16);
    vector(node.translation, 3);
    vector(node.rotation, 4);
    vector(node.scale, 3);
    if ('children' in node && !Array.isArray(node.children)) bad('子节点列表无效');
    for (const child of node.children || []) {
      index(nodes, child, 'children');
      if (parents.has(child)) bad('节点存在多个父引用');
      parents.add(child);
    }
  }
  const roots = nodes.map((_, i) => i).filter((i) => !parents.has(i));
  for (const scene of doc.scenes || []) {
    if ('nodes' in scene && !Array.isArray(scene.nodes)) bad('场景节点列表无效');
    const used = new Set();
    for (const i of scene.nodes || []) {
      index(nodes, i, 'scene.nodes');
      if (parents.has(i) || used.has(i)) bad('场景引用重复或非根节点');
      used.add(i);
    }
  }
  const selected = doc.scenes?.length || 'scene' in doc
    ? new Set(index(doc.scenes, doc.scene ?? 0, 'scene').nodes || []) : new Set(roots);
  let visible = false;
  for (const i of roots) {
    const active = selected.has(i);
    if (active && 'mesh' in nodes[i]) visible = true;
    for (const child of nodes[i].children || []) {
      roots.push(child);
      if (active) selected.add(child);
    }
  }
  if (roots.length !== nodes.length) bad('节点存在循环引用');
  if (nodes.length && !visible) bad('默认场景未引用网格');
  return doc;
}

export function checkGlbReplacement(before, after, native) {
  const src = glbLayout(before), next = glbLayout(after);
  if (next.images?.length || next.textures?.length || next.skins?.length || next.animations?.length ||
      next.nodes?.some((n) => 'skin' in n || 'weights' in n) ||
      next.meshes.some((mesh) => 'weights' in mesh || mesh.primitives.some((p) => 'targets' in p)))
    throw Error('整件替换仅支持静态无贴图 GLB，贴图请单独替换');
  if (!native) return;
  for (const name of ['meshes', 'materials', 'nodes', 'scenes']) {
    const order = (doc) => JSON.stringify((doc[name] || []).map((m) => m.name ?? null));
    if (order(src) !== order(next)) throw Error('GLB 子资源名称或顺序变化 · ' + name);
  }
}
