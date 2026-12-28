import { safePath } from '../knowledge/zip.js';

// V2 Creator stores scripts and binary resources in a single gzip member. The
// alphabet is RFC 1924 with "<" replaced by "." for an HTML raw text element.
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;.=>?@^_\x60{|}~';
const digits = new Uint8Array(128).fill(255);
for (let i = 0; i < 85; ++i) digits[alphabet.charCodeAt(i)] = i;
const MiB = 1024 * 1024;
const maxPacked = 12 * MiB,
  maxExpanded = 48 * MiB;
const invalid = (reason) => {
  throw Error('Creator 内嵌资源' + reason);
};
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

function decode85(text, length) {
  if (text.length !== Math.ceil(length / 4) * 5) invalid('编码长度不符');
  const bytes = new Uint8Array((text.length / 5) * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0, pos = 0; i < text.length; pos += 4) {
    let n = 0;
    for (let j = 0; j < 5; ++j) {
      const digit = digits[text.charCodeAt(i++)];
      if (!(digit < 85)) invalid('编码无效');
      n = n * 85 + digit;
    }
    if (n > 0xffffffff) invalid('编码溢出');
    view.setUint32(pos, n);
  }
  if (bytes.subarray(length).some((b) => b !== 0)) invalid('填充无效');
  return bytes.subarray(0, length);
}

function encode85(bytes) {
  const text = new Uint8Array(Math.ceil(bytes.length / 4) * 5);
  for (let i = 0, pos = 0; i < bytes.length; i += 4, pos += 5) {
    let n = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
    for (let k = 4; k >= 0; --k) {
      text[pos + k] = alphabet.charCodeAt(n % 85);
      n = Math.floor(n / 85);
    }
  }
  return decoder.decode(text);
}

// fflate.gunzipSync does not check the trailer CRC. Validate both output size
// and contents before exposing decoded files or accepting any replacement.
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; ++bit) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n;
});
function unpack(packed, expanded) {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.length);
  if (view.getUint32(0) !== 0x1f8b0800 || view.getUint32(packed.length - 4, true) !== expanded)
    invalid('gzip 头或解压长度无效');
  const raw = fflate.gunzipSync(packed, { out: new Uint8Array(expanded + 1) });
  if (raw.length !== expanded) invalid('解压长度不符');
  let crc = -1;
  for (let i = 0; i < raw.length; ++i) crc = crcTable[(crc ^ raw[i]) & 255] ^ (crc >>> 8);
  if (~crc >>> 0 !== view.getUint32(packed.length - 8, true)) invalid('校验失败');
  return raw;
}

// Locate only the two data blocks. Do not instantiate a DOM, execute scripts,
// resolve links or match decoys inside comments and unrelated inline scripts.
function blocks(html) {
  if (!html.includes('creator-files') && !html.includes('creator-bytes')) return null;
  const tags = /<!--[\s\S]*?-->|<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const found = new Map();
  for (let tag; (tag = tags.exec(html)); ) {
    const name = tag[1]?.toLowerCase();
    if (!['script', 'style', 'textarea', 'title'].includes(name)) continue;
    const end = new RegExp('</' + name + '\\s*>', 'ig');
    const start = (end.lastIndex = tags.lastIndex);
    const close = end.exec(html);
    if (!close) break;
    tags.lastIndex = end.lastIndex;
    if (name !== 'script' || !tag[0].includes('creator-')) continue;
    const attrs = new Map();
    for (const a of tag[0].matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
      attrs.set(a[1].toLowerCase(), a[2] ?? a[3] ?? a[4]);
    const id = attrs.get('id');
    if (id !== 'creator-files' && id !== 'creator-bytes') continue;
    const type = id === 'creator-files' ? 'application/json' : 'application/octet-stream';
    if (attrs.has('src') || attrs.get('type')?.toLowerCase() !== type || found.has(id))
      invalid('标签无效或重复');
    if (close.index - start > 16 * MiB) invalid('标签超过大小限制');
    found.set(id, { start, end: close.index, text: html.slice(start, close.index) });
  }
  if (!found.size) return null;
  if (found.size !== 2) invalid('缺少索引或压缩数据');
  return { index: found.get('creator-files'), payload: found.get('creator-bytes') };
}

function readIndex(text) {
  const doc = JSON.parse(text);
  const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (
    !object(doc) ||
    !object(doc.resources) ||
    !object(doc.aliases) ||
    !Number.isInteger(doc.bytes) ||
    doc.bytes < 20 ||
    doc.bytes > maxPacked ||
    !Number.isInteger(doc.expanded) ||
    doc.expanded < 0 ||
    doc.expanded > maxExpanded
  )
    invalid('索引或大小无效');
  const { resources, aliases, expanded } = doc;
  if (Object.keys(resources).length + Object.keys(aliases).length > 50000) invalid('文件数过多');
  for (const [name, target] of Object.entries(aliases)) {
    safePath(name);
    if (Object.hasOwn(resources, name) || typeof target !== 'string' || !Object.hasOwn(resources, target))
      invalid('别名无效');
  }
  const parts = [];
  for (const [name, value] of Object.entries(resources)) {
    safePath(name);
    if (typeof value === 'string' && /^data:[\w.+-]+\/[\w.+-]+;base64,/.test(value)) continue;
    if (!Array.isArray(value) || value.length !== 3) invalid('条目无效');
    const [offset, size, type] = value;
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(size) ||
      size < 0 ||
      offset + size > expanded ||
      typeof type !== 'string'
    )
      invalid('条目越界');
    parts.push({ name, offset, size, type });
  }
  parts.sort((a, b) => a.offset - b.offset || a.size - b.size);
  let cursor = 0;
  for (const part of parts) {
    if (part.offset !== cursor) invalid('区间重叠或缺失');
    cursor += part.size;
  }
  if (cursor !== expanded) invalid('索引长度不符');
  return { doc, parts };
}

export function creatorArchive(html) {
  const original = blocks(html);
  if (!original) return null;
  const { doc, parts } = readIndex(original.index.text);
  const raw = unpack(decode85(original.payload.text, doc.bytes), doc.expanded);
  const files = new Map();
  for (const { name, offset, size, type } of parts) {
    if (/\.(?:js|json)$/i.test(name) && /^(?:application\/(?:json|javascript)|text\/javascript)$/i.test(type))
      files.set(name, decoder.decode(raw.subarray(offset, offset + size)));
  }
  function render(changed = new Map(), outerHTML = html) {
    if (!(changed instanceof Map)) invalid('修改清单无效');
    const edits = new Map();
    let length = doc.expanded;
    for (const [name, text] of changed) {
      if (!files.has(name) || typeof text !== 'string') invalid('只能更新归档内的脚本或 JSON');
      if (files.get(name) === text) continue;
      length -= doc.resources[name][1];
      if (length + text.length > maxExpanded) invalid('修改后超过大小限制');
      const bytes = encoder.encode(text);
      length += bytes.length;
      if (length > maxExpanded) invalid('修改后超过大小限制');
      edits.set(name, bytes);
    }
    if (!edits.size) return outerHTML;
    // Optional outer edits (e.g. ordinary PNG data URIs in creator-files) may
    // change offsets in the HTML, but may not replace this archive's source.
    const current = outerHTML === html ? original : blocks(outerHTML);
    if (!current || current.payload.text !== original.payload.text) invalid('原件已变化');
    let index = doc;
    if (current.index.text !== original.index.text) {
      const next = readIndex(current.index.text);
      if (
        JSON.stringify(next.parts) !== JSON.stringify(parts) ||
        next.doc.bytes !== doc.bytes ||
        JSON.stringify(next.doc.aliases) !== JSON.stringify(doc.aliases)
      )
        invalid('文件映射已变化');
      index = next.doc;
    }
    const resources = { ...index.resources };
    const next = new Uint8Array(length);
    let cursor = 0;
    for (const { name, offset, size, type } of parts) {
      const bytes = edits.get(name) ?? raw.subarray(offset, offset + size);
      resources[name] = [cursor, bytes.length, type];
      next.set(bytes, cursor);
      cursor += bytes.length;
    }
    const packed = fflate.gzipSync(next, { level: 9, mtime: 0 });
    if (packed.length > maxPacked) invalid('修改后压缩包超过大小限制');
    packed[9] = 255;
    const metadata = JSON.stringify({ ...index, resources, expanded: length, bytes: packed.length })
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const patches = [
      [current.index, metadata],
      [current.payload, encode85(packed)],
    ];
    for (const [{ start, end }, content] of patches.sort(([a], [b]) => b.start - a.start))
      outerHTML = outerHTML.slice(0, start) + content + outerHTML.slice(end);
    return outerHTML;
  }
  return { files: new Map(files), render };
}
