import { encode, hash, openZip } from '../knowledge/zip.js';

export const limit = 15 * 1024 * 1024;
export const engineOf = (mode) => (mode === 'batch' ? 'html' : mode);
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

// Parse only inert markup. Reading a template never loads the linked resources.
function checkHtml(text, name) {
  const template = document.createElement('template');
  template.innerHTML = text;
  const root = template.content;
  if (!root.firstElementChild) throw Error(name + ' 不是有效的 HTML 试玩');
  if (
    root.querySelector('meta[name="playcools-export-channel" i]') ||
    /(?:^|[._-])google-test\.html?$/i.test(name)
  )
    throw Error(name + ' 已有渠道标记或是 Google 测试版，请选择通用源件');
  if (root.querySelector('meta[name="playable-review-version"]'))
    throw Error('请使用试玩文件，不能上传工作台本身');
  const external = [
    ...root.querySelectorAll('script[src], link[rel="stylesheet"][href], img[src], video[src], audio[src]'),
  ].some((el) => {
    const url = (el.getAttribute('src') || el.getAttribute('href') || '').trim();
    return url && !/^(data:|#)/i.test(url);
  });
  return external ? name + ' 引用了外部资源，渠道包可能缺少内容。' : '';
}

export async function freezeInputs(sources, names, engine, signal) {
  const result = [];
  for (const [i, src] of sources.entries()) {
    signal.throwIfAborted();
    const raw = src.file || new File([src.html], src.name, { type: 'text/html' });
    if (!raw.size || raw.size > limit) throw Error(raw.name + ' 为空或超过 15 MiB');
    const bytes = await raw.arrayBuffer();
    const file = src.file
      ? new File([bytes], raw.name, { type: raw.type, lastModified: raw.lastModified })
      : raw;
    let warning = '';
    if (engine === 'cocos') {
      if (!/\.zip$/i.test(raw.name)) throw Error('请选择 Cocos web-mobile.zip');
      const zip = await openZip(file);
      const entries = [...zip.members.keys()];
      if (
        !entries.some((path) => /^(?:[^/]+\/)?index\.html?$/i.test(path)) ||
        !entries.some((path) => !/^__MACOSX\//.test(path) && /\.(js|wasm|bin|json)$/i.test(path))
      )
        throw Error('请选择含 index.html 和构建资源的 Cocos ZIP，不能使用批量 HTML 压缩包');
    } else {
      if (!/\.html?$/i.test(raw.name)) throw Error('请选择单文件 HTML / HTM');
      warning = checkHtml(src.html ?? (await file.text()), raw.name);
    }
    result.push({ file, packageName: names[i], sha256: await hash(bytes), warning });
  }
  return result;
}

export async function sourceKey(mode, entries) {
  if (!entries.length) return '';
  const ids = [];
  for (const item of entries) {
    if (item.file?.size > limit) throw Error('源文件超过 15 MiB');
    const bytes = item.file ? await item.file.arrayBuffer() : encode(item.originalHTML);
    ids.push([item.name, await hash(bytes)]);
  }
  return 'channel-source-v1-' + (await hash(encode(JSON.stringify([mode, ids]))));
}

export function fingerprint(input, preset) {
  return hash(
    encode(JSON.stringify([input.sha256, input.packageName, preset.engine, preset.id, preset.digest])),
  );
}
