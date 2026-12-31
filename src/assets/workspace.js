import { checkGlbReplacement } from './playable-assets.js';
import { scanShellMedia } from './media.js';
// Keep byte spans in the original source. Two identical inline images can be
// independent slots. Embedded resources can also have multiple manifest aliases.
export const reviewAssets = (() => {
  const manifestFile = 'html-shell-resources.json',
    legacyExport = '.htmlpatch-resource-export.json';
  const manifestNames = [manifestFile, legacyExport, '.htmlpatch-resources.json'];
  const encode = (s) => new TextEncoder().encode(s);
  const digest = async (bytes) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  const bytes = (url) => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const clean = (s) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(-100);
  function dataURL(data, mime) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([data], { type: mime }));
    });
  }
  async function imageSize(url) {
    const im = new Image();
    im.src = url;
    await im.decode();
    return [im.naturalWidth, im.naturalHeight];
  }
  function format(b) {
    const str = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
    if (str(0, 4) === 'RIFF') return { WEBP: 'webp', WAVE: 'wav' }[str(8, 4)];
    if (b[0] === 137 && str(1, 3) === 'PNG') return 'png';
    if (b[0] === 255 && b[1] === 216) return 'jpg';
    if (str(0, 3) === 'GIF') return 'gif';
    if (str(0, 4) === 'OggS') return 'ogg';
    if (str(0, 3) === 'ID3' || (b[0] === 255 && (b[1] & 0xe0) === 0xe0 && b[1] & 6)) return 'mp3';
    if (str(4, 4) === 'ftyp') return /avif|avis/.test(str(8, 24)) ? 'avif' : 'mp4';
    if (str(0, 4) === 'fLaC') return 'flac';
    if (str(0, 2) === 'BM') return 'bmp';
    if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'ico';
    if (/<svg[\s>]/i.test(new TextDecoder().decode(b.subarray(0, 1000)))) return 'svg';
    if (b[0] === 255 && (b[1] & 0xf6) === 0xf0) return 'aac';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    return '';
  }
  function create(html, name, entry = 'index.html') {
    const scan = scanShellMedia(html, { bytes, digest, encode, format, entry });
    const { items, models, render } = scan,
      staged = new Map(),
      applied = new Map(),
      mapped = new Map();
    let basePromise,
      directory = null,
      diskState = null;
    const shellIds = new Map();
    let folder = clean(name.replace(/\.html?$/i, '')) + '-assets';
    const current = (i) => staged.get(i) || items[i].url;
    const pending = () => items.some((a) => staged.get(a.i) !== applied.get(a.i));
    const summary = (rows) => digest(encode(JSON.stringify(rows.map((r) => [r.资源路径, r.原始摘要]))));
    async function base() {
      basePromise ||= scan.ready.then(() =>
        Promise.all(items.map(async (a) => ({ a, hash: await digest(bytes(a.url)) }))),
      );
      return basePromise;
    }
    function partsOf(path) {
      const p = Array.isArray(path) ? path : typeof path === 'string' ? path.split(/[\\/]/) : [];
      if (
        !p.length ||
        p.some(
          (v) =>
            typeof v !== 'string' ||
            !v ||
            /[<>:"/\\|?*\x00-\x1f]/.test(v) ||
            /[. ]$/.test(v) ||
            v === '.' ||
            v === '..',
        )
      )
        throw Error('资源清单包含无效文件路径');
      return p;
    }
    const key = (p) => p.join('/').normalize('NFC').toLowerCase();
    function verifyTree(paths) {
      const files = new Set(),
        folders = new Set();
      for (const p of paths) {
        const file = key(p);
        if (files.has(file) || folders.has(file)) throw Error('清单文件路径冲突 · ' + p.join('/'));
        let parent = '';
        for (const part of p.slice(0, -1)) {
          parent += (parent ? '/' : '') + key([part]);
          if (files.has(parent)) throw Error('清单目录与文件冲突 · ' + parent);
          folders.add(parent);
        }
        files.add(file);
      }
    }
    async function validate(a, data, matchDimensions = true) {
      if (a.mime === 'model/gltf-binary') {
        checkGlbReplacement(bytes(a.url), data, a.creator);
        const url = await dataURL(data, a.mime);
        await scan.contract.track(a, url, data, digest);
        return url;
      }
      const actual = format(data),
        original = format(bytes(a.url));
      if (!original || original !== actual) throw Error(a.name + ' 的编码格式应为 ' + a.mime);
      const url = await dataURL(data, a.mime);
      if (a.mime.startsWith('image/')) {
        const [from, to] = await Promise.all([(a.dimensions ||= imageSize(a.url)), imageSize(url)]);
        if ((matchDimensions || a.binding) && String(from) !== String(to))
          throw Error(a.name + ' 需要 ' + from.join(' × ') + ' 像素，当前为 ' + to.join(' × '));
      }
      await scan.contract.track(a, url, data, digest);
      return url;
    }
    async function inventory() {
      await scan.ready;
      const rows = await Promise.all(items.map(async (a) => {
        const data = bytes(current(a.i));
        return { id: a.binding?.id || a.raw, mime: a.mime, bytes: data.length, sha256: await digest(data) };
      }));
      return { items: rows, models: models.length,
        images: rows.filter((a) => a.mime.startsWith('image/')).length,
        audio: rows.filter((a) => a.mime.startsWith('audio/')).length };
    }
    function stage(i, url) {
      if (url === items[i].url) staged.delete(i);
      else staged.set(i, url);
    }
    async function files() {
      const ordered = [...(await base())].sort(
        (l, r) => Number(l.a.mime.startsWith('audio/')) - Number(r.a.mime.startsWith('audio/')),
      );
      const out = Object.create(null),
        rows = [],
        used = new Set();
      // Reserve imported filenames before assigning names to newly discovered resources.
      for (const p of mapped.values()) used.add(key(p));
      for (const { a, hash } of ordered) {
        let p = mapped.get(a.i);
        if (!p) {
          p = a.path;
          let n = 1;
          while (used.has(key(p))) {
            const f = a.path.at(-1).replace(/(\.[^.]+)$/, '（' + ++n + '）$1');
            p = [a.path[0], f];
          }
        }
        used.add(key(p));
        out[p.join('/')] = bytes(current(a.i));
        rows.push({ 资源路径: shellIds.get(a.i) || a.resource, 文件路径: p, 原始摘要: hash });
      }
      out[manifestFile] = encode(
        JSON.stringify({ 版本: 1, 基准摘要: await summary(rows), 文件: rows }, null, 2),
      );
      return out;
    }
    async function readWorkspace(filename, raw, read, allowMissing = false) {
      const m = JSON.parse(new TextDecoder().decode(raw));
      if (
        m?.版本 !== 1 ||
        !Array.isArray(m.文件) ||
        !m.文件.length ||
        m.文件.length > 10000 ||
        (filename === legacyExport && m.类型 !== 'HtmlPatch资源')
      )
        throw Error('资源清单格式无效');
      if (m.生成工具 === '试玩工作台' && m.基准摘要 !== (await digest(encode(html))))
        throw Error('工作区与当前源 HTML 的基准摘要不同');
      const local = await base(),
        byPath = new Map(local.map((e) => [e.a.resource, e])),
        byHash = new Map();
      for (const e of local) {
        if (shellIds.has(e.a.i)) byPath.set(shellIds.get(e.a.i), e);
      }
      for (const e of local) {
        if (!byHash.has(e.hash)) byHash.set(e.hash, []);
        byHash.get(e.hash).push(e);
      }
      const ids = new Set(),
        diskKeys = new Set(),
        used = new Set(),
        matches = [],
        rows = [];
      for (const row of m.文件) {
        const id = row?.资源路径,
          p = partsOf(row?.文件路径),
          k = key(p);
        if (typeof id !== 'string' || !id || ids.has(id) || diskKeys.has(k))
          throw Error('资源清单包含无效或重复映射');
        ids.add(id);
        diskKeys.add(k);
        let e = byPath.get(id);
        if (e && row.原始摘要 !== undefined && e.hash !== row.原始摘要) e = null;
        if (!e) {
          const candidates = byHash.get(row.原始摘要) || [];
          const exact = candidates.filter(({ a }) => a.raw === id || key(a.path) === k);
          e = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : null;
        }
        if (!e || used.has(e.a.i)) throw Error('基准资源不匹配或有重复候选 · ' + id);
        used.add(e.a.i);
        matches.push({ e, p, id });
        rows.push({ 资源路径: id, 原始摘要: e.hash });
      }
      verifyTree([...manifestNames.map((n) => [n]), ...matches.map((row) => row.p)]);
      if (m.文件.some((r) => r.原始摘要 === undefined) && m.基准摘要 !== (await summary(rows)))
        throw Error('清单基准摘要与当前资源不匹配');
      const next = new Map(staged),
        mapping = new Map(mapped),
        paths = [],
        hashes = new Map(),
        resolved = new Set();
      for (const {
        e: { a, hash },
        p,
      } of matches) {
        const file = await read(p, a, hash);
        if (!file) {
          if (allowMissing) continue;
          throw Error('工作区缺少 ' + p.join('/'));
        }
        if (resolved.has(key(file.path))) throw Error('多个资源指向同一个文件 · ' + file.path.join('/'));
        resolved.add(key(file.path));
        paths.push([a.i, file.path]);
        mapping.set(a.i, file.path);
        const sha = await digest(file.data);
        hashes.set(file.path.join('/'), sha);
        if (sha === hash) next.delete(a.i);
        else next.set(a.i, await validate(a, file.data, false));
      }
      verifyTree([...manifestNames.map((n) => [n]), ...mapping.values()]);
      const nextIds = new Map(shellIds);
      if (filename !== '.htmlpatch-resources.json' && !m.生成工具)
        for (const { e, id } of matches) nextIds.set(e.a.i, id);
      const uniqueIds = new Set(local.map(({ a }) => nextIds.get(a.i) || a.resource));
      if (uniqueIds.size !== local.length) throw Error('清单中的资源路径有冲突');
      shellIds.clear();
      for (const [i, id] of nextIds) shellIds.set(i, id);
      staged.clear();
      for (const [i, u] of next) staged.set(i, u);
      mapped.clear();
      for (const [i, p] of mapping) mapped.set(i, p);
      return { filename, paths, manifest: await digest(raw), hashes, missing: matches.length - paths.length };
    }
    async function importZip(data) {
      const entries = Object.create(null),
        seen = new Set();
      let total = 0,
        count = 0;
      const all = fflate.unzipSync(data, {
        filter: (f) => {
          if (
            ++count > 10000 ||
            (total += f.originalSize) > 512 * 1024 * 1024 ||
            f.originalSize > 64 * 1024 * 1024
          )
            throw Error('资源 ZIP 超过大小或文件数限制');
          if (f.name.endsWith('/')) return false;
          const k = key(partsOf(f.name));
          if (seen.has(k)) throw Error('资源 ZIP 中存在重复路径');
          seen.add(k);
          return true;
        },
      });
      const manifests = Object.keys(all).filter(
        (n) =>
          manifestNames.includes(n.split('/').at(-1).toLowerCase()) && !n.split('/').includes('__MACOSX'),
      );
      if (manifests.length !== 1) throw Error('请选择只含一个资产清单的 ZIP');
      const path = manifests[0],
        prefix = path.slice(0, path.lastIndexOf('/') + 1);
      for (const n of Object.keys(all))
        if (n !== path && n.startsWith(prefix)) {
          const p = partsOf(n.slice(prefix.length));
          entries[key(p)] = { path: p, data: all[n] };
        }
      let hashes;
      const result = await readWorkspace(
        path.split('/').at(-1).toLowerCase(),
        all[path],
        async (p, a, hash) => {
          const direct = entries[key(p)] || entries[key(a.path)];
          if (direct) return direct;
          const names = [p.at(-1), a.path.at(-1)].map((v) => v.normalize('NFC').toLowerCase());
          const matches = Object.values(entries).filter((f) => names.includes(key(f.path.slice(-1))));
          if (matches.length > 1) throw Error('同名资源有多个候选 · ' + p.at(-1));
          if (matches.length) return matches[0];
          // A pristine file may also have been renamed. Only a unique content match is safe.
          hashes ||= Promise.all(Object.values(entries).map(async (f) => [await digest(f.data), f]));
          const originals = (await hashes).filter(([h]) => h === hash);
          if (originals.length > 1) throw Error('相同内容有多个候选 · ' + p.join('/'));
          return originals[0]?.[1];
        },
        true,
      );
      return { replaced: staged.size, missing: result.missing };
    }
    async function fileAt(dir, parts, create = false) {
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create });
      return dir.getFileHandle(parts.at(-1), { create });
    }
    const binary = async (file) => new Uint8Array(await (await file.getFile()).arrayBuffer());
    async function manifestAt(dir) {
      const found = [];
      for (const f of manifestNames) {
        try {
          await dir.getFileHandle(f);
          found.push(f);
        } catch (e) {
          if (e.name !== 'NotFoundError') throw e;
        }
      }
      if (found.length > 1) throw Error('目录包含多个资源清单');
      return found[0];
    }
    async function readDir(dir) {
      const f = await manifestAt(dir);
      if (!f) throw Error('目录缺少资源清单');
      diskState = await readWorkspace(f, await binary(await dir.getFileHandle(f)), async (p) => ({
        path: p,
        data: await binary(await fileAt(dir, p)),
      }));
    }
    async function writeDir() {
      if (
        (await digest(await binary(await directory.getFileHandle(diskState.filename)))) !== diskState.manifest
      )
        throw Error('磁盘清单已变化，请先读取目录修改');
      const changes = [];
      for (const [i, parts] of diskState.paths) {
        const k = parts.join('/'),
          data = bytes(current(i)),
          next = await digest(data);
        const file = await fileAt(directory, parts),
          now = await digest(await binary(file));
        if (now === next) {
          diskState.hashes.set(k, now);
          continue;
        }
        if (now !== diskState.hashes.get(k)) throw Error(k + ' 已在磁盘修改，请先读取目录修改');
        changes.push({ file, k, data, next });
      }
      for (const { file, k, data, next } of changes) {
        const stream = await file.createWritable();
        await stream.write(data);
        await stream.close();
        diskState.hashes.set(k, next);
      }
      return changes.length;
    }
    async function bind() {
      if (!window.showDirectoryPicker) throw Error('此浏览器可用资源 ZIP 读写工作区');
      const picked = await showDirectoryPicker({ mode: 'readwrite' });
      let dest = picked;
      if (!(await manifestAt(picked)) && picked.name !== folder)
        dest = await picked.getDirectoryHandle(folder, { create: true });
      if (!(await manifestAt(dest))) {
        if (!(await dest.keys().next()).done) throw Error('请选择空目录或已有资产清单的目录');
        const output = await files();
        for (const [path, data] of Object.entries(output)) {
          const stream = await (await fileAt(dest, partsOf(path), true)).createWritable();
          await stream.write(data);
          await stream.close();
        }
      }
      await readDir(dest);
      directory = dest;
    }
    return {
      items,
      models,
      ready: scan.ready,
      inventory,
      // Pending replacements are for audition only. Match the bytes actually
      // loaded in the sandbox and leave image/model data untouched.
      audioDigest: (i) => digest(bytes(applied.get(i) || items[i].url)),
      current,
      pending,
      staged,
      applied,
      render,
      bind,
      get directory() {
        return directory;
      },
      get folder() {
        return folder;
      },
      setName(value) {
        folder = (clean(value.trim()) || clean(name.replace(/\.html?$/i, ''))) + '-assets';
      },
      refresh: () => readDir(directory),
      writeDir,
      importZip,
      zip: async () => fflate.zipSync(await files(), { level: 0 }),
      stageFile: async (i, data) => stage(i, await validate(items[i], data)),
      restore: (i) => staged.delete(i),
      commit(map) {
        applied.clear();
        for (const [i, url] of map) applied.set(i, url);
      },
    };
  }
  return { create };
})();
