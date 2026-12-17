import routes from '../../scripts/kbtools/routes.json';
import { safePath, openZip, hash, makeZip, encode, limits } from './zip.js';
import { fileKind, nameOf, extOf, makeLibrary, newID, pack } from './manifest.js';
import { reviewAssets } from '../assets/workspace.js';
import { sceneGroups, parameterPreview } from './creator.js';

export { routes };
const ignore =
  /(?:^|\/)(?:\.|(?:node_modules|library|temp|__pycache__|logs|builds?|cache|private|knowledge-center|coverage|references)\/|dist\/.*\.map$)/i;
const evidence =
  /^(?:evidence|reports|reviews?|tests?|captures|comparisons|delivery|variants|snapshots|qa)\//i;
const allowed =
  /\.(?:png|jpe?g|webp|gif|bmp|avif|mp[34]|ogg|wav|flac|m4a|webm|mov|aac|anim|scene|prefab|effect|mtl|shader|frag|vert|plist|fnt|ttf|woff2?|otf|glb|gltf|fbx|obj|bin|atlas|json|txt|meta|skel|tsx?|m?js|cjs|css|html?|md|csv|xml|lua|cs|yml|yaml)$/i;
const sensitive =
  /(?:^|\/)(?:secrets?|credentials?|auth|token|passwords?|private[-_]?key|service[-_]?account|npm-shrinkwrap|package-lock)\b/i;
const groupMatchers = [
  ['guide', /引导|手势|手指|指引|guide|tutorial|finger|joystick|hand(?:[._-]|$)/i],
  [
    'settlement',
    /结算|奖励|胜利|失败|settle(?:ment)?[._/-]|settlement|victory|defeat|end[-_]?card|game[_-]?(?:win|fail|over|result)/i,
  ],
  ['hud', /hud|top[-_ ]?ui|进度条|金币栏|体力栏|顶部|倒计时|头像/i],
];
function detect(path) {
  return groupMatchers.find(([_, re]) => re.test(path))?.[0];
}
function isCocos(path, code) {
  return (
    /\.(scene|prefab)$/i.test(path) ||
    (path.endsWith('package.json') && /"creator(?:Version)?"\s*:/i.test(code)) ||
    (/\.html?$/i.test(path) &&
      /(?:cocos[- ]?creator|Cocos3dGameContainer|cocos-js\/_virtual_cc|cc\.director|cc\.game\.run|System\.register\(["']cc["']|application\.ejs)/i.test(
        code,
      ))
  );
}
export function workflow(name, engine, brief = '') {
  const info = routes[engine];
  if (!Object.hasOwn(routes, engine)) throw Error('请指定 HTML 或 Cocos 流程');
  return {
    format: 'playable-workflow',
    version: 1,
    name,
    engine,
    brief,
    provider: info.provider,
    steps: info.steps,
  };
}

function decodeMedia(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// HTML resource tables frequently store aliases separately from the payload.
// Retain those aliases, especially for related atlas/JSON/image triples.
async function inlineMedia(text, path, put) {
  const aliases = new Map();
  for (const match of text.matchAll(/["']([^'"\r\n]{1,120})["']\s*:\s*["']([a-f0-9]{32,64})["']/gi))
    aliases.set(match[2], match[1]);
  const seen = new Set(),
    urls = new Set();
  let count = 0;
  async function add(label, ext, url) {
    if (urls.has(url)) return;
    urls.add(url);
    const name = (label || 'resource-' + (count + 1))
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .replace(/^[. ]+|[. ]+$/g, '')
      .slice(0, 110);
    if (ext === 'txt' && /[._-]atlas$/i.test(name)) ext = 'atlas';
    const clean = ext.replace(/[^a-z0-9]/gi, '');
    let filename = name.replace(new RegExp('[._-]' + clean + '$', 'i'), '') + '.' + clean;
    count++;
    if (seen.has(filename.toLowerCase())) filename = count + '-' + filename;
    seen.add(filename.toLowerCase());
    await put(path + '.media/' + filename, decodeMedia(url));
  }
  for (const match of text.matchAll(
    /data:(image\/(?:png|webp|jpeg|jpg|avif|gif|bmp)|audio\/(?:mpeg|ogg|wav|mp3|mp4|aac)|video\/(?:mp4|webm)|model\/gltf-binary|application\/json|text\/plain)(?:;charset=[\w.-]+)?;base64,[A-Za-z0-9+/=]+/gi,
  )) {
    const type = match[1].toLowerCase();
    const before = text.slice(Math.max(0, match.index - 148), match.index);
    const key = before.match(/["']([^'"\r\n]{1,120})["']\s*:\s*["']$/)?.[1];
    if (!key && ['application/json', 'text/plain'].includes(type)) continue;
    const ext =
      {
        'audio/mpeg': 'mp3',
        'audio/mp4': 'm4a',
        'image/jpeg': 'jpg',
        'text/plain': 'txt',
        'model/gltf-binary': 'glb',
      }[type] || type.split('/')[1];
    await add(aliases.get(key) || key, ext, match[0]);
  }
  const assets = reviewAssets.create(text, nameOf(path), nameOf(path));
  await assets.ready;
  for (const media of [...assets.items, ...assets.models.filter((m) => m.kind === 'GLB' && m.url)]) {
    const link = media.i != null ? assets.current(media.i) : media.url;
    const filename = media.kind === 'GLB' ? 'model.glb' : media.path?.at(-1) || 'resource.bin';
    await add(aliases.get(media.raw) || media.name || filename, extOf(filename), link);
  }
}

async function inventory(input) {
  const source = [];
  if (input.length === 1 && /\.zip$/i.test(input[0].name)) {
    const archive = await openZip(input[0]);
    for (const [name, record] of archive.members)
      source.push({ path: name, size: record.bytes, read: () => archive.get(name) });
  } else
    for (const file of input)
      source.push({
        path: file.webkitRelativePath || file.name,
        size: file.size,
        read: async () => new Uint8Array(await file.arrayBuffer()),
      });
  if (!source.length) throw Error('请选择项目目录或资源文件');
  const root = source[0].path.split('/')[0] + '/';
  if (source.every((s) => s.path.startsWith(root)))
    for (const item of source) item.path = item.path.slice(root.length);
  return source;
}

function spine(data, row, pathToFile, strings) {
  const version = String(data?.skeleton?.spine || '');
  if (!Array.isArray(data?.bones) || !data?.animations) return;
  const base = row.path.replace(/\.(?:json|skel)$/i, '');
  const aid = pathToFile.get(base + '.atlas') || pathToFile.get(base + '.atlas.txt');
  const fail = (reason) => ({ type: 'unavailable', reason });
  if (!aid) return fail('缺少同名 atlas');
  const atlas = strings.get(aid);
  if (!atlas) return fail('图集无法读取');
  const parent = row.path.slice(0, row.path.lastIndexOf('/') + 1);
  const pages = [];
  const blocks = atlas.trim().split(/\r?\n\s*\r?\n/);
  for (const block of blocks) {
    const name = block.trim().split(/\r?\n/)[0].trim();
    let file = pathToFile.get(parent + name);
    if (
      !file &&
      blocks.length === 1 &&
      base.includes('.media/') &&
      base.endsWith(name.replace(/\.[^.]+$/, ''))
    )
      file = pathToFile.get(base + '.' + extOf(name));
    if (!file) return fail('缺少图集页 ' + name);
    pages.push({ file, name });
  }
  const skins = Array.isArray(data.skins)
    ? data.skins.map((s) => s?.name).filter(Boolean)
    : Object.keys(data.skins || {});
  return {
    type: 'spine',
    atlas: aid,
    pages,
    version: version.match(/^\d+\.\d+/)?.[0] || '',
    exportVersion: version,
    actions: Object.keys(data.animations),
    skins,
    format: /\.skel$/i.test(row.path) ? 'binary' : 'json',
  };
}

function resolvePath(base, value) {
  if (!value || /[:\\]/.test(value)) return '';
  const parts = base.split('/');
  parts.pop();
  for (const segment of value.split('/')) {
    if (segment === '..') {
      if (!parts.length) return '';
      parts.pop();
    } else if (segment !== '.' && segment) parts.push(segment);
  }
  return parts.join('/');
}

export async function analyze(input, name, progress = () => {}, engine = 'auto', includeEvidence = false) {
  const project = newID(),
    doc = {
      format: 'playable-knowledge',
      version: 1,
      id: newID(),
      name,
      files: [],
      entries: [],
      projects: [],
    };
  const skipped = [],
    payloads = new Map(),
    pathToFile = new Map(),
    strings = new Map(),
    uuid = new Map();
  const source = await inventory(input);
  let bytes = 0,
    cocos = false,
    read = 0,
    basis = '',
    unresolvedCount = 0,
    searchBudget = 3000000;
  const unresolved = [],
    metadata = new Map(),
    scenes = [];
  function missing(file, dependency) {
    unresolvedCount++;
    if (unresolved.length < 1500) unresolved.push({ file, dependency });
  }
  async function add(path, data) {
    if (pathToFile.has(path)) throw Error('项目中出现重名路径 · ' + path);
    bytes += data.byteLength;
    if (bytes > limits.total || doc.files.length >= limits.files) throw Error('项目过大，请按模块拆分');
    const sha256 = await hash(data),
      id = 'f-' + (await hash(encode(project + '\0' + path))).slice(0, 24);
    doc.files.push({ id, project, path, sha256, size: data.byteLength, state: 'candidate' });
    payloads.set(sha256, data);
    pathToFile.set(path, id);
    return id;
  }
  for (const file of source) {
    const { path, size } = file;
    if (
      !allowed.test(path) ||
      ignore.test(path) ||
      (!includeEvidence && evidence.test(path)) ||
      sensitive.test(path) ||
      size > limits.file
    ) {
      skipped.push(path);
      continue;
    }
    safePath(path);
    const data = await file.read();
    const id = await add(path, data);
    if (
      /\.(?:meta|json|atlas|txt|md|scene|prefab|anim|effect|mtl|ts|js|gltf|html?)$/i.test(path) &&
      size < 32 * 1024 * 1024
    ) {
      const text = new TextDecoder().decode(data);
      if (!evidence.test(path) && isCocos(path, text)) {
        cocos = true;
        if (!basis || path === 'package.json') basis = path;
      }
      if (/\.html?$/i.test(path)) {
        try {
          await inlineMedia(text, path, async (mediaPath, raw) => {
            if (raw.length + bytes > limits.total || raw.length > limits.file)
              throw Error('嵌入媒体总量超出限制');
            const fid = await add(mediaPath, raw);
            doc.files.at(-1).origin = id;
            if (/\.(?:json|atlas|txt)$/i.test(mediaPath)) strings.set(fid, new TextDecoder().decode(raw));
          });
        } catch {
          skipped.push('未拆分内嵌资源 · ' + path);
        }
      } else strings.set(id, text);
    }
    if (++read % 25 === 0 || read === source.length) progress(read, source.length);
  }
  if (!doc.files.length) throw Error('未发现支持的项目文件。可导入图片、模型、Spine、HTML、脚本或工程目录。');
  const team = pathToFile.has('playable.build.json') && source.some((f) => f.path.startsWith('.workflow/'));
  const detected = cocos ? 'cocos' : team ? 'team-html' : 'html';
  doc.engine = engine === 'auto' ? detected : engine;
  doc.workflow = workflow(name, doc.engine);
  const sourceInfo = {
    id: project,
    name,
    engine: doc.engine,
    sourceKind: 'project',
    verification: 'static-only',
    detectedEngine: detected,
    basis: basis || (team ? 'playable.build.json 与 .workflow' : 'HTML / 资产目录'),
  };
  doc.projects.push(sourceInfo);
  const byId = new Map(doc.files.map((f) => [f.id, f]));
  for (const row of doc.files)
    if (row.path.endsWith('.meta')) {
      const base = byId.get(pathToFile.get(row.path.slice(0, -5)));
      if (!base) continue;
      base.links = [row.id];
      try {
        const data = JSON.parse(strings.get(row.id));
        metadata.set(base.id, data);
        if (typeof data.uuid === 'string') {
          base.uuid = data.uuid;
          const id = data.uuid.split('@')[0];
          if (uuid.has(id) && uuid.get(id) !== base.id) {
            uuid.set(id, null);
            missing(base.path, '重复 UUID · ' + id);
          } else uuid.set(id, base.id);
        }
      } catch {}
    }
  const groups = new Map();
  function resolve(uid) {
    return typeof uid === 'string' ? uuid.get(uid.split('@')[0]) : null;
  }
  function texture(uid) {
    const id = resolve(uid);
    if (!id || fileKind(byId.get(id).path) !== 'image') return null;
    const out = { file: id },
      subs = metadata.get(id)?.subMetas || {};
    const sub =
      subs[uid.split('@').at(-1)] || Object.values(subs).find((v) => v?.importer === 'sprite-frame');
    const user = sub?.userData;
    if (user?.width && user.height)
      out.crop = Object.fromEntries(
        ['trimX', 'trimY', 'width', 'height', 'rawWidth', 'rawHeight', 'rotated'].map((k) => [
          k,
          user[k] || 0,
        ]),
      );
    return out;
  }
  for (const file of doc.files) {
    const { path, id } = file;
    if (path.endsWith('.meta')) continue;
    const row = {
      id: 'a-' + id,
      file: id,
      files: [id],
      project,
      title: nameOf(path),
      kind: fileKind(path),
      state: 'candidate',
    };
    const isBinary = extOf(path) === 'skel';
    const code = isBinary
      ? new TextDecoder().decode(payloads.get(file.sha256).subarray(0, 128))
      : strings.get(id);
    const links = new Set(file.links || []);
    if (code) {
      const ids = new Set();
      for (const match of code.matchAll(/"__uuid__"\s*:\s*"([^"@]+)(?:@[^"]*)?"/g)) ids.add(match[1]);
      for (const uid of ids) {
        const asset = resolve(uid);
        if (!asset) missing(path, uid);
        else if (asset !== id) links.add(asset);
      }
      if (/\.md$/i.test(path)) {
        if (/^(?:design|reviews|plans)\//.test(path)) row.kind = 'workflow';
        row.title = code.match(/^#\s+([^\n\r]+)/m)?.[1]?.slice(0, 128) || row.title;
        row.search = code.slice(0, Math.min(24000, searchBudget));
        searchBudget -= row.search.length;
      } else if (/\.(?:anim|prefab|scene)$/i.test(path)) {
        let data;
        try {
          data = JSON.parse(code);
        } catch {}
        if (data && /\.scene$/i.test(path)) scenes.push({ file, data });
        if (/\.prefab$/i.test(path) && code.includes('cc.ParticleSystem')) row.kind = 'effect';
        if (data && ['motion', 'effect'].includes(row.kind)) {
          const related = new Set();
          row.preview = parameterPreview(data, row.kind, (uid) => {
            const tex = texture(uid);
            if (tex) related.add(tex.file);
            return tex;
          });
          for (const ref of related) {
            row.files.push(ref);
            links.add(ref);
          }
          row.thumb = [...related][0];
        }
      } else if (/\.json$/i.test(path) || isBinary) {
        let data;
        if (isBinary)
          data = {
            skeleton: { spine: code.match(/(?:3\.8|4\.2)\.\d+/)?.[0] || '' },
            bones: [],
            animations: {},
          };
        else
          try {
            data = JSON.parse(code);
          } catch {}
        const p = spine(data, file, pathToFile, strings);
        if (p) {
          row.kind = 'spine';
          row.preview = p;
          if (p.type === 'spine') {
            row.files.push(p.atlas, ...p.pages.map((page) => page.file));
            row.tags = [p.exportVersion, ...p.actions, ...p.skins].filter((v) => typeof v === 'string');
            for (const ref of row.files) if (ref !== id) links.add(ref);
            row.thumb = p.pages[0]?.file;
          }
        }
      } else if (extOf(path) === 'gltf') {
        try {
          const src = JSON.parse(code);
          for (const ref of [...(src.images || []), ...(src.buffers || [])]) {
            if (!ref.uri || ref.uri.startsWith('data:')) continue;
            const f = pathToFile.get(resolvePath(path, decodeURIComponent(ref.uri)));
            if (f) links.add(f);
            else missing(path, ref.uri);
          }
        } catch {}
      }
    }
    if (links.size) file.links = [...links];
    const role = detect(path);
    if (role && ['image', 'motion', 'spine'].includes(row.kind)) {
      if (!groups.has(role)) groups.set(role, []);
      groups.get(role).push(row.id);
      row.tags = [...(row.tags || []), role];
    }
    doc.entries.push(row);
  }
  if (!doc.entries.length) throw Error('项目只有元数据，无法生成资源条目');
  const byEntry = new Map(doc.entries.map((e) => [e.id, e]));
  for (const scene of scenes) doc.entries.push(...sceneGroups(scene.data, scene.file, byEntry, resolve));
  for (const [kind, members] of groups) {
    const title = { hud: 'HUD 组件', guide: '引导 UI 组件', settlement: '结算组件' }[kind];
    doc.entries.push({
      id: 'set-' + project + '-' + kind,
      project,
      title,
      kind,
      members,
      state: 'candidate',
      summary: '按来源路径归类，请核对组件、依赖和布局。',
    });
  }
  sourceInfo.unresolvedCount = unresolvedCount;
  doc.analysis = {
    verification: 'static-only',
    scriptCount: doc.entries.filter((e) => ['script', 'sdk'].includes(e.kind)).length,
    detectedEngine: detected,
    override: detected !== doc.engine,
    unresolved,
    unresolvedCount,
    skippedCount: skipped.length,
    embedded: doc.files.filter((f) => f.origin).length,
    includeEvidence,
  };
  doc.provenance = {
    source: '本机项目分析',
    basis: sourceInfo.basis,
    skipped: skipped.length,
    verification: 'static-only',
    rights: '请在目标工程核对授权、使用条件和外部依赖。',
  };
  return makeLibrary(doc, async (sha) => payloads.get(sha));
}

export async function projectKit(lib, engine, brief, progress) {
  const { doc } = lib;
  const zip = makeZip();
  const bundle = lib.original instanceof Blob ? lib.original : await pack(doc, lib.read, progress);
  const data = new Uint8Array(await bundle.arrayBuffer());
  const route = { ...workflow(doc.name, engine, brief), library: doc.id, librarySha256: await hash(data) };
  const text = (path, value) => zip.add(path, encode(value), true);
  zip.add('knowledge.playkb.zip', data);
  text('workflow.json', JSON.stringify(route, null, 2));
  text('workflow.py', window.reviewProjectRunner);
  text(
    'design/需求.md',
    '# ' +
      doc.name +
      '\n\n' +
      (brief || '待补充项目目标、输入、规则和验收条件。') +
      '\n\n## 选型\n\n' +
      doc.entries.map((e) => '- ' + e.title + ' · ' + e.id).join('\n'),
  );
  text(
    'README.md',
    '# ' +
      doc.name +
      ' · ' +
      routes[engine].name +
      '\n\n' +
      '这是项目知识库和工作流起点。使用 Python 3.10 以上版本运行。原件只解包到 references，不自动写入游戏。\n\n' +
      '1. python -X utf8 workflow.py verify\n2. python -X utf8 workflow.py query 关键词\n3. python -X utf8 workflow.py unpack\n4. python -X utf8 workflow.py status\n\n' +
      '## 开发阶段\n\n' +
      route.steps.map(([id, name, note]) => '- ' + name + ' (' + id + ') · ' + note).join('\n') +
      '\n\n证据准备好后运行 python -X utf8 workflow.py record 阶段标识 证据相对路径。原开发管线入口为 ' +
      route.provider +
      '。记录不会授予审批或美术发布资格。\n',
  );
  return zip.finish();
}
