// A full studio library can contain thousands of files. Read its central
// directory once and inflate only the resources actually requested by the UI.
const MiB = 1024 * 1024;
export const limits = { file: 128 * MiB, total: 1024 * MiB, manifest: 48 * MiB, files: 50000 };
export const textDecoder = new TextDecoder('utf-8', { fatal: true });
export const encode = (text) => new TextEncoder().encode(text);
export async function hash(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}

export function safePath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 1600 ||
    /[\\:\x00-\x1f]/.test(value) ||
    value.split('/').some((part) => !part || part === '..' || part === '.')
  )
    throw Error('压缩包内含无效文件路径');
  return value;
}

export function portablePath(path) {
  return safePath(path)
    .split('/')
    .map((part) => {
      const name = part.replace(/[<>:"|?*]/g, '_').replace(/^[ .]+|[ .]+$/g, '');
      return !name || /^(con|prn|nul|aux|com\d|lpt\d)(\.|$)/i.test(name) ? '_' + name : name;
    })
    .join('/');
}

// A Blob made directly from a File can retain the OS file handle, including
// after an IndexedDB round trip. Materialize independent blocks so moving
// the ZIP after import cannot invalidate either the active or stored copy.
export async function independentArchive(file, progress) {
  if (!file.size || file.size > limits.total + 128 * MiB) throw Error('ZIP 容量超出范围，请按项目拆分');
  const blocks = [],
    step = 8 * MiB;
  for (let offset = 0; offset < file.size; offset += step) {
    const end = Math.min(offset + step, file.size);
    const data = await file.slice(offset, end).arrayBuffer();
    if (data.byteLength !== end - offset) throw Error('读取原 ZIP 时文件已变化');
    blocks.push(new Blob([data]));
    progress?.(Math.ceil(end / step), Math.ceil(file.size / step), '复制独立的本机副本');
  }
  const archive = new Blob(blocks, { type: 'application/zip' });
  if (archive.size !== file.size) throw Error('ZIP 副本长度不符');
  progress?.(0, 1, '核对知识库索引和原件');
  return archive;
}

// An embedded private edition contains inert, fixed-size base64 blocks. Data
// from an imported library is never loaded as JS, an iframe or a stylesheet.
export function seedSource(node) {
  const block = 3 * MiB;
  const size = Number(node.dataset.size);
  const parts = Array.from(node.children);
  return {
    size,
    async blob(progress) {
      const output = [];
      for (const [i, part] of parts.entries()) {
        const text = part.firstChild?.data;
        if (!text) throw Error('内置资源块丢失，请重新生成工作台');
        const bytes = Uint8Array.fromBase64
          ? Uint8Array.fromBase64(text)
          : await this.read(i * block, Math.min(block, size - i * block));
        output.push(new Blob([bytes]));
        if (i % 8 === 0 || i === parts.length - 1) {
          progress(i + 1, parts.length);
          await new Promise((done) => requestAnimationFrame(done));
        }
      }
      const blob = new Blob(output, { type: 'application/zip' });
      if (blob.size !== size) throw Error('内置库长度不匹配');
      return blob;
    },
    async read(offset, length) {
      const out = new Uint8Array(length);
      let wrote = 0;
      while (wrote < length) {
        const i = Math.floor(offset / block);
        const at = offset % block,
          take = Math.min(length - wrote, block - at);
        const start = Math.floor(at / 3) * 4,
          end = Math.ceil((at + take) / 3) * 4;
        const encoded = parts[i]?.firstChild;
        if (!encoded) throw Error('内置资源块丢失，请重新生成工作台');
        const segment = encoded.substringData(start, end - start);
        if (Uint8Array.fromBase64)
          out.set(Uint8Array.fromBase64(segment).subarray(at % 3, (at % 3) + take), wrote);
        else {
          const raw = atob(segment);
          for (let j = 0; j < take; j++) out[wrote + j] = raw.charCodeAt(j + (at % 3));
        }
        wrote += take;
        offset += take;
      }
      return out;
    },
  };
}

function sourceOf(blob) {
  if (blob.read) return blob;
  // Cache the last few pages while verifying many small adjacent entries.
  const pages = new Map(),
    size = blob.size,
    chunk = MiB;
  return {
    size,
    async read(off, len) {
      const at = Math.floor(off / chunk) * chunk;
      if (off + len > at + chunk || len > chunk / 2)
        return new Uint8Array(await blob.slice(off, off + len).arrayBuffer());
      if (!pages.has(at)) {
        if (pages.size >= 6) pages.delete(pages.keys().next().value);
        pages.set(
          at,
          blob
            .slice(at, at + chunk)
            .arrayBuffer()
            .then((buf) => new Uint8Array(buf)),
        );
      }
      const page = await pages.get(at);
      return page.subarray(off - at, off - at + len);
    },
  };
}
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const u16 = (d, i) => d.getUint16(i, true);
const u32 = (d, i) => d.getUint32(i, true);
export async function openZip(blob, { flatFiles = false } = {}) {
  const source = sourceOf(blob),
    size = source.size;
  if (size < 22 || size > limits.total + 128 * MiB) throw Error('ZIP 容量超出范围，请按项目拆分');
  async function read(offset, length) {
    if (offset < 0 || length < 0 || offset + length > size) throw Error('ZIP 偏移量越界');
    const data = await source.read(offset, length);
    if (data.length !== length) throw Error('压缩包不完整');
    return data;
  }
  const end = Math.min(65557, size);
  const tail = view(await read(size - end, end));
  let e = end - 22;
  while (e >= 0 && (u32(tail, e) !== 0x06054b50 || e + 22 + u16(tail, e + 20) !== end)) e--;
  if (e < 0 || u16(tail, e + 4) || u16(tail, e + 6)) throw Error('请选择完整的单卷 ZIP');
  const count = u16(tail, e + 10),
    length = u32(tail, e + 12),
    offset = u32(tail, e + 16);
  if (count > limits.files + 20 || length > limits.manifest || offset + length > size - end + e)
    throw Error('ZIP 目录超出限制');
  const central = await read(offset, length),
    dir = view(central);
  const members = new Map();
  let cursor = 0,
    total = 0;
  for (let k = 0; k < count; k++) {
    if (cursor + 46 > length || u32(dir, cursor) !== 0x02014b50) throw Error('ZIP 目录损坏');
    const flags = u16(dir, cursor + 8),
      method = u16(dir, cursor + 10),
      encoded = u32(dir, cursor + 20),
      bytes = u32(dir, cursor + 24);
    const n = u16(dir, cursor + 28),
      at = u32(dir, cursor + 42);
    const name = textDecoder.decode(central.subarray(cursor + 46, cursor + 46 + n));
    if (flatFiles) {
      // DOS volume/directory/reparse attributes and Unix file type (when present).
      const attrs = u32(dir, cursor + 38),
        type = attrs >>> 28;
      if (name.includes('/') || attrs & 0x418 || (type && type !== 8))
        throw Error('压缩包只允许顶层普通文件');
    }
    cursor += 46 + n + u16(dir, cursor + 30) + u16(dir, cursor + 32);
    if (name.endsWith('/')) continue;
    safePath(name);
    if (members.has(name)) throw Error('ZIP 内存在重名文件 ' + name.slice(-80));
    if (flags & 1 || ![0, 8].includes(method)) throw Error('不支持加密或其他压缩算法');
    total += bytes;
    if (
      bytes > limits.file ||
      encoded > limits.file + MiB ||
      total > limits.total + limits.manifest ||
      at + 30 + encoded > offset ||
      (method === 0 && bytes !== encoded)
    )
      throw Error('压缩项大小异常，请拆分或重新打包');
    members.set(name, { at, method, bytes, encoded });
  }
  if (cursor !== length) throw Error('ZIP 目录长度不匹配');
  async function dataOffset(name, { at, method, encoded }) {
    const h = view(await read(at, 30));
    if (u32(h, 0) !== 0x04034b50 || u16(h, 8) !== method || u16(h, 6) & 1) throw Error('ZIP 文件头不匹配');
    const start = at + 30 + u16(h, 26) + u16(h, 28);
    if (start + encoded > offset) throw Error('ZIP 数据越界');
    if (flatFiles && textDecoder.decode(await read(at + 30, u16(h, 26))) !== name)
      throw Error('ZIP 本地文件名与目录不符');
    return start;
  }
  // Validate all headers before passing an archive to a download or directory writer.
  if (flatFiles) for (const [name, meta] of members) meta.start = await dataOffset(name, meta);
  async function get(name) {
    const meta = members.get(name);
    if (!meta) throw Error('缺少文件 ' + name.slice(-87));
    const { method, bytes, encoded } = meta;
    const start = meta.start ?? (await dataOffset(name, meta));
    const data = await read(start, encoded);
    if (method === 0) return data;
    const result = fflate.inflateSync(data, { out: new Uint8Array(bytes + 1) });
    if (result.length !== bytes) throw Error('压缩数据与文件大小不一致');
    return result;
  }
  return { members, get };
}

// Zip entries are passed directly to Blob parts instead of building a second
// hundreds-of-megabytes in-memory Uint8Array for a complete export.
export function makeZip() {
  const parts = [],
    names = new Set();
  let error;
  const zip = new fflate.Zip((err, chunk) => {
    if (err) error = err;
    else parts.push(new Blob([chunk]));
  });
  function add(name, bytes, compress = false) {
    safePath(name);
    if (names.has(name)) throw Error('导出文件名冲突 · ' + name);
    names.add(name);
    const stream = compress ? new fflate.ZipDeflate(name, { level: 4 }) : new fflate.ZipPassThrough(name);
    stream.mtime = new Date(2000, 0, 1);
    zip.add(stream);
    stream.push(bytes, true);
    if (error) throw error;
  }
  return {
    add,
    finish() {
      zip.end();
      if (error) throw error;
      return new Blob(parts, { type: 'application/zip' });
    },
  };
}
