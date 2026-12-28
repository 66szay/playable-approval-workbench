import { hash, limits, openZip, safePath, textDecoder } from '../knowledge/zip.js';
import { addVersion, htmlText, logEvent } from './model.js';
import { isStageLink, stageLinkHint, stageOriginals, stagePreview } from '../source/stages.js';

export function buildOrder(a, b) {
  return Math.max(a.modified, a.releaseTime || 0) - Math.max(b.modified, b.releaseTime || 0) ||
    Number(!!a.stageCount) - Number(!!b.stageCount) || Number(!!a.primary) - Number(!!b.primary);
}

const excluded =
  /(?:^|\/)(?:\.git|\.workbench|\.creator|node_modules|library|temp|cache|__MACOSX|__pycache__|logs|private|\.venv|coverage|knowledge-center|打包结果|试玩参考-[a-f0-9]{20})\//i;
const evidence =
  /(?:^|\/)(?:evidence|reviews?|comparisons|reports?|docs|qa|tests?|showcase|tools|scripts|src|references|authoring)\//i;
const metadata =
  /(?:^|[\/!])(?:package|project-record|playable\.build|build-manifest|workflow|cocos-stages|包体记录|过程试玩)\.json$/i;
const engineMarker =
  /Cocos3dGameContainer|cocos[- ]?creator|cc\.director|cc\.game\.run|cocos-js\/_virtual_cc|System\.register\(["']cc["']/i;
export const stem = (name) => name.replace(/\.(?:html?|zip)$/i, '');
export const basename = (path) => path.split(/[\/!]/).pop();
const isGame = (name) => /\.html?$/i.test(name);
const wait = () => new Promise((resolve) => setTimeout(resolve, 0));

const skipBuildDir =
  /^(?:assets|inbox|交付包|验收|history|archive|snapshots|settings|profiles|extensions|vendor|\.cache|stage-previews)$/i;
export async function buildFiles(root, projectFolder, includeMetadata = false) {
  const files = [];
  async function walk(dir, path) {
    for await (const entry of dir.values()) {
      const relative = path + entry.name;
      if (isStageLink(relative) || /\.standalone\.html?$/i.test(relative)) continue;
      if (entry.kind === 'directory') {
        if (excluded.test(relative + '/') || evidence.test(relative + '/') || skipBuildDir.test(entry.name))
          continue;
        if (
          root !== projectFolder &&
          entry.name === projectFolder?.name &&
          (await projectFolder.isSameEntry(entry))
        )
          continue;
        await walk(entry, relative + '/');
      } else if (
        ((includeMetadata && metadata.test(relative)) || /\.(html?|zip)$/i.test(entry.name)) &&
        !/\.(playproj|playkb)\.zip$/i.test(entry.name)
      ) {
        const file = await entry.getFile();
        Object.defineProperty(file, 'webkitRelativePath', { value: root.name + '/' + relative });
        files.push(file);
      }
    }
  }
  await walk(root, '');
  return files;
}

export async function droppedFiles(data) {
  const items = Array.from(data.items || []);
  const roots = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const direct = [...data.files];
  if (!roots.some((r) => r.isDirectory)) return direct;
  if (roots.length !== 1 || items.length !== 1) throw Error('请一次拖入一个工程目录');
  const files = [];
  async function collect(item, path) {
    const isFile = item.kind === 'file' || item.isFile;
    if (excluded.test(path + (isFile ? '' : '/')) || /(?:^|\/)\.(?:web-game-pack|osupload)\.local\.json$/i.test(path)) return;
    if (isFile) {
      if (!/\.(html?|zip|json|scene|prefab)$/i.test(path)) return;
      const file = item.getFile ? await item.getFile() : await new Promise((ok, fail) => item.file(ok, fail));
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      files.push(file);
      return;
    }
    if (item.kind === 'directory') {
      for await (const entry of item.values()) await collect(entry, path + '/' + entry.name);
      return;
    }
    const reader = item.createReader();
    for (;;) {
      const entries = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (!entries.length) break;
      for (const entry of entries) await collect(entry, path + '/' + entry.name);
    }
  }
  // Obtain the handle in the original drop gesture. On Windows the legacy
  // entry reader can reject valid non-ASCII child names as malformed URLs.
  const dir = await items[0].getAsFileSystemHandle?.().catch(() => null);
  // Only the original dropped File carries a Windows path back to the desktop host.
  if (dir && document.body.hasAttribute('data-native')) dir.droppedFile = direct[0];
  await collect(dir || roots[0], dir?.name || roots[0].name);
  files.sourceFolder = dir;
  return files;
}

export function detectEngine(text) {
  return engineMarker.test(text) ? 'cocos' : 'html';
}
export function groupLabel(path) {
  const match = /(?:^|[-_/!\s])([vr][0-9]{1,6}(?:\.[0-9]+)*)(?=$|[-_/!.\s])/i.exec(path);
  return match?.[1].toLowerCase() || '';
}
function classify(path, html, starter) {
  const name = basename(path);
  if (!/<[a-z][\s\S]*>/i.test(html)) return '无效 HTML';
  const head = html.slice(0, 8192);
  // A first edit can keep the starter's branded title or heading. Limit the
  // exception to the tracked root entry, never other files or an actual workbench.
  const editedEntry = starter && path === 'index.html' && html !== starter;
  const toolTitles = head.match(/<(?:title|h1)[^>]*>[^<]*(?:工作台|审阅台|对照报告)[^<]*/gi) || [];
  if (
    /<meta[^>]+name=["']playable-review-version/i.test(head) ||
    /(?:工作台|审阅台|对照|报告|图鉴|动效回放|compare|viewer|tuner|report)/i.test(name) ||
    toolTitles.some((title) => !editedEntry || !starter.includes(title + '<'))
  )
    return '工具与资料';
  if (
    /(?:^|[\/!])(?:web-mobile|web-desktop)\//i.test(path) ||
    /<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)\s*=\s*["'](?!data:|blob:|#)[^"']+\.(?:m?js|css)(?:[?#][^"']*)?["']/i.test(
      html.slice(0, 65536),
    )
  )
    return '多文件构建';
  if (evidence.test(path) || /(?:^|[\/!])(?:history|archive|snapshots)\//i.test(path)) return '待核对';
  return '可试玩';
}
function fileInput(file, root) {
  let path = (file.webkitRelativePath || file.name).replaceAll('\\', '/');
  if (root && path.startsWith(root + '/')) path = path.slice(root.length + 1);
  return { path, size: file.size, read: async () => new Uint8Array(await file.arrayBuffer()), file };
}
async function fromZip(file, prefix) {
  const zip = await openZip(file);
  return [...zip.members].map(([path, { bytes }]) => ({
    path: prefix + '!' + path,
    modified: file.lastModified,
    size: bytes,
    read: () => zip.get(path),
  }));
}

// Static inspection only. A source directory, a Creator build and a playable ZIP
// all commonly have an index.html. A scan must not launch any of them.
export async function scan(files, progress = () => {}, starter = null) {
  if (!files.length) throw Error('没有选择文件');
  const root = files[0].webkitRelativePath?.split('/')[0] || '';
  const result = {
    name: root || stem(files[0].name),
    engine: 'auto',
    source: root || files[0].name,
    files: [],
    notes: [],
    skipped: 0,
    aliases: 0,
    anchors: [],
    missing: [],
    embedded: [],
  };
  const hashes = new Map(),
    inputs = [],
    archives = [];
  let total = 0,
    processed = 0,
    cocos = false,
    team = false,
    htmlProject = false,
    stop = false;
  const warn = (message) => {
    if (result.notes.length < 80) result.notes.push(message);
  };
  const queue = (source) => {
    const { path } = source;
    if (isStageLink(path)) {
      if (files.length === 1 && !archives.length) warn(stageLinkHint);
      return;
    }
    if (excluded.test(path) || !path || path.includes('/.git/')) return;
    if (/\.scene$|\.prefab$/i.test(path) && !evidence.test(path)) cocos = true;
    if (!isGame(path) && !metadata.test(path) && !/\.zip$/i.test(path)) return;
    if (inputs.length > limits.files) throw Error('候选文件过多，请按项目分开导入');
    try {
      safePath(path);
    } catch {
      warn('跳过无效路径 · ' + path);
      return;
    }
    if (/\.zip$/i.test(path)) {
      if (/(?:\.playkb|\.playproj)\.zip$/i.test(path)) return;
      archives.push(source);
    } else inputs.push(source);
  };
  for (const f of files) queue(fileInput(f, root));
  const stage = async (source) => {
    const { path, size } = source;
    const data = await source.read();
    if (data.length !== size) throw Error('扫描期间文件已变化 · ' + path);
    if (metadata.test(path)) {
      let meta;
      try {
        meta = JSON.parse(textDecoder.decode(data));
      } catch {
        return;
      }
      if (
        /(?:^|[\/!])package\.json$/i.test(path) &&
        !evidence.test(path) &&
        (meta?.creator || meta?.creatorVersion)
      ) {
        cocos = true;
        const tag = meta.creator?.version || meta.creatorVersion;
        if (typeof tag === 'string') result.anchors.push('Creator ' + tag);
      }
      if (/(?:^|[\/!])playable\.build\.json$/i.test(path)) htmlProject = true;
      if (/(?:^|[\/!])project-record\.json$/i.test(path) && meta?.workflow_version) team = true;
      if (meta?.format === 'playable-workflow' && meta.version === 1) {
        if (['html', 'team-html', 'cocos'].includes(meta.engine)) result.engine = meta.engine;
        if (typeof meta.name === 'string') result.name = meta.name;
        if (typeof meta.brief === 'string') result.brief = meta.brief;
        if (typeof meta.librarySha256 === 'string') result.anchors.push('知识包 ' + meta.librarySha256);
      }
      if (meta?.output?.sha256 && typeof meta.output.path === 'string') result.embedded.push(meta.output);
      if (Array.isArray(meta) && /(?:包体记录|过程试玩)\.json$/i.test(path)) {
        for (const row of meta.slice(0, 5000))
          if (row && typeof row.path === 'string' && typeof row.sha256 === 'string')
            result.embedded.push(row);
      }
      return;
    }
    let text;
    try {
      text = htmlText(data);
    } catch {
      warn('跳过非 UTF-8 文件 · ' + path);
      return;
    }
    if (isStageLink(path, text)) {
      if (files.length === 1 && !archives.length) warn(stageLinkHint);
      return;
    }
    const kind = classify(path, text, starter);
    if (kind === '工具与资料' || kind === '多文件构建' || kind === '无效 HTML') {
      warn(kind + ' · ' + path);
      result.skipped++;
      return;
    }
    if (kind === '可试玩' && detectEngine(text) === 'cocos') cocos = true;
    const sha256 = await hash(data);
    const existing = hashes.get(sha256);
    if (existing) {
      existing.paths.push(path);
      if (kind === '可试玩') existing.kind = kind;
      existing.group ||= groupLabel(path);
      result.aliases++;
      return;
    }
    const item = {
      name: basename(path),
      paths: [path],
      sha256,
      size,
      kind,
      modified: source.modified || source.file?.lastModified || 0,
      read: source.read,
      group: groupLabel(path),
      spec: '',
    };
    const preview = stagePreview(text);
    if (preview.stages.length && !preview.active) {
      item.stageCount = preview.stages.length;
      item.spec = '阶段预览 · ' + item.stageCount + ' 段';
      if (/(?:^|[\/!])preview\/(?:[^/]+\/)?index\.html$/i.test(path)) {
        item.originals = [];
        for (const original of stageOriginals(text))
          item.originals.push(await hash(new TextEncoder().encode(original)));
      }
    }
    result.files.push(item);
    hashes.set(sha256, item);
  };
  // Prefer direct locations when the same bytes also occur in a delivery ZIP.
  for (let pass = 0; pass < 2 && !stop; pass++) {
    const candidates = inputs.splice(0);
    for (const source of candidates) {
      const { path, size } = source;
      if (total + size > limits.total) {
        warn('本轮检查达到 1 GiB，请分目录继续导入');
        stop = true;
        break;
      }
      if (!size || size > limits.file || (metadata.test(path) && size > limits.manifest)) {
        warn('文件为空或过大 · ' + path);
        continue;
      }
      total += size;
      if (processed++ % 8 === 0) {
        progress('已检查 ' + (processed - 1) + ' 个文件', path);
        await wait();
      }
      try {
        await stage(source);
      } catch (e) {
        warn(path + ' · ' + e.message);
      }
    }
    if (pass === 0)
      for (const z of archives.slice(0, 100)) {
        if (!z.file || stop) continue;
        progress('检查压缩包', z.path);
        try {
          const entries = await fromZip(z.file, z.path);
          const names = entries.map((e) => e.path.split('!').at(-1));
          const multi =
            names.includes('application.js') &&
            names.includes('index.html') &&
            names.some((n) => n.startsWith('assets/'));
          if (multi) {
            cocos = true;
            warn('多文件构建 · ' + z.path);
            continue;
          }
          if (names.some((n) => n.endsWith('.scene')) && names.some((n) => n.endsWith('package.json'))) {
            cocos = true;
            warn('Creator 源工程 · ' + z.path);
          }
          for (const e of entries) if (!/\.zip$/i.test(e.path)) queue(e);
        } catch (e) {
          warn('未读入 ' + z.path + ' · ' + e.message);
        }
      }
  }
  if (archives.length > 100) warn('仅检查前 100 份压缩包，请分批导入');
  if (result.engine === 'auto')
    result.engine = cocos
      ? 'cocos'
      : team
        ? 'team-html'
        : htmlProject || result.files.length
          ? 'html'
          : 'auto';
  for (const row of result.embedded) {
    const f = hashes.get(row.sha256);
    if (
      f &&
      f.paths.some((p) => p === row.path || p.endsWith('!' + row.path) || p.endsWith('/' + row.path))
    ) {
      if (row.source && typeof row.source === 'string' && !f.paths.includes(row.source))
        f.paths.push(row.source);
      if (row.label === '主工程') f.primary = true;
      if (row.label) f.spec = String(row.label).slice(0, 100);
      if (/build-manifest/.test(row.path) || (!row.label && !row.source))
        result.anchors.push(row.path + ' · ' + row.sha256);
    } else result.missing.push(row.path);
  }
  if (result.missing.length) warn(result.missing.length + ' 条旧清单位置或指纹未匹配，未作为已归档文件');
  for (const row of result.files) {
    if (!row.originals) continue;
    const match = row.originals.map((sha) => hashes.get(sha)).find((item) => item?.kind === '可试玩');
    if (match) row.releaseTime = match.modified;
    delete row.originals;
  }
  result.source = [result.source, ...new Set(result.anchors)].join(' · ').slice(0, 1800);
  result.files.sort(
    (a, b) =>
      Number(!!b.primary) - Number(!!a.primary) ||
      a.paths[0].localeCompare(b.paths[0], 'zh-CN', { numeric: true }),
  );
  return result;
}

export async function importRows(doc, rows, settings, blobs, progress = () => {}) {
  const groups = new Map();
  let index = 0,
    active;
  for (const f of rows) {
    progress(++index, rows.length);
    const data = await f.read();
    if (data.length !== f.size || (await hash(data)) !== f.sha256)
      throw Error('文件已变化，请重新扫描 · ' + f.name);
    blobs.set(f.sha256, new Blob([data]));
    const group = settings.mode === 'one' ? 'all' : (settings.mode === 'group' && f.group) || f.sha256;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(f);
  }
  for (const [key, files] of groups) {
    const one = groups.size === 1;
    const title =
      one && settings.title
        ? settings.title
        : files.length === 1
          ? stem(files[0].name)
          : key + ' · ' + files.length + ' 份包体';
    const parentId = settings.parentId || null;
    const v = addVersion(
      doc,
      { ...settings, title: title.slice(0, 120), parentId, unknown: !parentId && !settings.root },
      files,
      false,
    );
    const focus = files.findIndex((f) => f.sha256 === settings.focus);
    if (focus >= 0) active = v.packages[focus].id;
  }
  if (active && settings.activate !== false) doc.current = active;
  logEvent(doc, '导入 ' + rows.length + ' 份内容 · ' + groups.size + ' 个版本 · ' + settings.source);
}
