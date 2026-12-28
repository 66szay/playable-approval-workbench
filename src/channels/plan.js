import { encode, hash } from '../knowledge/zip.js';
import { stripAutoplayPreview, stripAutoplayPreviewBytes } from '../source/autoplay.js';

export const engineOf = (mode) => (mode === 'batch' || mode === 'raw' ? 'html' : mode);

export function checkSource(file, engine) {
  if (!['cocos', 'unity', 'html'].includes(engine)) throw Error('请选择构建来源以确定引擎');
  if (!(engine === 'cocos' ? /\.zip$/i : /\.html?$/i).test(file.name))
    throw Error('源文件与引擎不匹配，请按构建来源选择 Cocos ZIP、Luna HTML 或纯 HTML');
  if (!file.size) throw Error(file.name + ' 为空');
}

const stem = (value) => value.replace(/\.(?:html?|zip)$/i, '');
const unsafe = /[<>:"/\\|?*\x00-\x1f\u007f\u202a-\u202e\u2066-\u2069]/;
export function packageNames(files, template, fallback) {
  const names = new Set();
  return files.map(({ name }, i) => {
    const serial = String(i + 1).padStart(2, '0');
    const pattern = template.trim() || '{包名}';
    const auto = files.length > 1 && !/\{(源名|序号)\}/.test(pattern);
    const fields = { 包名: stem(fallback || name), 源名: stem(name), 序号: serial };
    const value = (
      pattern.replace(/\{(包名|源名|序号)\}/g, (_, key) => fields[key]) + (auto ? '-' + serial : '')
    ).normalize('NFKC');
    if (
      !value ||
      value.length > 80 ||
      unsafe.test(value) ||
      /^[ .]|[ .]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(value)
    )
      throw Error('包名须为 1–80 个字符，请检查无效字符、保留名或批量后缀 · ' + value);
    const key = value.toLowerCase();
    if (names.has(key)) throw Error('同批包名重复，请加入 {序号} · ' + value);
    names.add(key);
    return value;
  });
}

// Source bindings below use the unchanged original. Request fingerprints must
// instead use the actual upload, excluding marked workbench-only HTML blocks.
export async function freezeInputs(sources, names, engine, signal) {
  const result = [];
  for (const [i, src] of sources.entries()) {
    signal.throwIfAborted();
    if (!src.file && typeof src.html !== 'string') throw Error('缺少打包源文件');
    const raw = src.file || new File([stripAutoplayPreview(src.html)], src.name, { type: 'text/html' });
    checkSource(raw, engine);
    let bytes = new Uint8Array(await raw.arrayBuffer());
    signal.throwIfAborted();
    if (src.file && engine !== 'cocos') bytes = stripAutoplayPreviewBytes(bytes);
    const file = src.file
      ? new File([bytes], raw.name, { type: raw.type, lastModified: raw.lastModified })
      : raw;
    checkSource(file, engine);
    result.push({ file, packageName: names[i], sha256: await hash(bytes) });
  }
  signal.throwIfAborted();
  return result;
}

export async function sourceKey(mode, entries) {
  if (!entries.length) return '';
  const ids = [];
  for (const item of entries) {
    const bytes = item.file ? await item.file.arrayBuffer() : encode(item.originalHTML);
    ids.push([item.name ?? item.file?.name, await hash(bytes)]);
  }
  return 'channel-source-v1-' + (await hash(encode(JSON.stringify([mode, ids]))));
}

// A local ZIP label is never transmitted. Renaming it cannot make a different request.
export function fingerprint(input, preset) {
  return hash(encode(JSON.stringify([input.sha256, input.file.name, preset.engine, preset.digest])));
}
