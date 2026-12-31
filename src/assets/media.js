import { creatorArchive } from './creator-archive.js';
import { htmlTable, playableAssets } from './playable-assets.js';

// Resolve HTML Shell's inline media keys while retaining exact edit locations in the source.
export const scanShellMedia = function (html, { bytes, digest, encode, format, entry }) {
  const archive = creatorArchive(html);
  const contract = playableAssets(html);
  const newSlots = new Map();
  const nested = new Map();
  const audioFields = /^(?:src|url|data|base64)$/;
  let target;
  const items = [],
    models = [],
    edits = [],
    aliases = new Map(),
    audioLabels = new Map(),
    textures = new Map();
  const names = html.match(/\bconst names\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
  if (names)
    try {
      for (const [name, key] of Object.entries(JSON.parse(JSON.parse(names[1])))) {
        if (!aliases.has(key)) aliases.set(key, []);
        aliases.get(key).push(name);
      }
    } catch {}
  // Old Creator packages have no public manifest. Recover display names from
  // serialized owners, keeping the original UUID as the unambiguous edit key.
  const owners = new Map();
  if (archive && !contract.doc) {
    const module = archive.files.get('assets/main/project.js');
    const literal = module?.match(/publish\('data',JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
    if (literal) {
      const project = JSON.parse(JSON.parse(literal[1]))?.project;
      for (const rows of [project?.scene, ...Object.values(project?.prefabs || {})]) {
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          const uid = row?._spriteFrame?.__uuid__ ?? row?._mesh?.__uuid__?.split('@')[0];
          const label = rows[row?.node?.__id__]?._name;
          if (!uid || typeof label !== 'string' || !label) continue;
          if (!owners.has(uid)) owners.set(uid, new Set());
          owners.get(uid).add(label);
        }
      }
    }
  }
  const types = {
    png: 'image/png',
    jpg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    mp4: 'audio/mp4',
    aac: 'audio/aac',
    flac: 'audio/flac',
    webm: 'audio/webm',
  };
  const ext = (mime) =>
    ({
      'image/jpeg': 'jpg',
      'image/svg+xml': 'svg',
      'audio/mpeg': 'mp3',
      'audio/mp4': 'm4a',
      'audio/x-wav': 'wav',
      'image/x-icon': 'ico',
    })[mime] || mime.split('/')[1];
  const safe = (name) => name.replace(/[^\w\u4e00-\u9fff.-]/g, '_').slice(0, 80) || 'media';
  function asURL(data, mime) {
    let raw = '';
    for (let i = 0; i < data.length; i += 32768) raw += String.fromCharCode(...data.subarray(i, i + 32768));
    return 'data:' + mime + ';base64,' + btoa(raw);
  }
  const quote = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
  // The single-file Cocos packer keeps source model labels in paths, even when
  // geometry is split into compressed .bin records and textures are deduplicated.
  const catalogs = [];
  function collectCocosModels() {
    const records = new Map(),
      byKey = new Map(items.filter((a) => a.mime.startsWith('image/')).map((a) => [a.raw, a]));
    for (const catalog of catalogs) {
      let paths = catalog.paths;
      // Compact Creator builds Deflate the path table, independently from the
      // Base122 payloads read by the game's own loader. Never parse those as JS.
      if (typeof paths === 'string') {
        try {
          if (paths.length > 4 * 1024 * 1024) continue;
          const raw = fflate.inflateSync(bytes(paths), { out: new Uint8Array(8 * 1024 * 1024) });
          paths = JSON.parse(new TextDecoder().decode(raw));
        } catch {
          continue;
        }
      }
      if (!paths || typeof paths !== 'object') continue;
      const entries = Object.entries(paths),
        owners = new Map();
      const source = /^(.+\.(?:glb|gltf|fbx)) \(([^)]+)\)$/i;
      const uuid = (path) => path.match(/\/([0-9a-f-]{36})(?:@|\.|$)/i)?.[1];
      for (const label of Object.keys(catalog.values)) {
        const match = source.exec(label),
          id = match && uuid(match[2]);
        if (id) owners.set(id, match[1]);
      }
      for (const [path, key] of entries) {
        if (typeof key !== 'string' || !Object.hasOwn(catalog.values, key)) continue;
        const name = owners.get(uuid(path)) || source.exec(key)?.[1];
        if (!name) continue;
        if (!records.has(name))
          records.set(name, { name, kind: 'Cocos 构建模型', parts: new Set(), refs: [] });
        const m = records.get(name);
        if (/\/native\/.*\.(?:bin|mesh)$/i.test(path)) m.parts.add(path);
        const asset = byKey.get(key);
        if (asset && /\/native\//.test(path) && !m.refs.some((r) => r.asset === asset))
          m.refs.push({ asset });
      }
    }
    for (const m of records.values())
      if (m.parts.size)
        models.push({
          ...m,
          meshCount: m.parts.size,
          keys: [...m.parts].map((p) =>
            p
              .split('/')
              .pop()
              .replace(/\.(?:bin|mesh)$/i, ''),
          ),
        });
  }

  function model(url, raw) {
    const b = bytes(url),
      view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 28 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) return;
    const jsonLength = view.getUint32(12, true),
      binStart = 28 + jsonLength;
    const doc = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jsonLength)));
    if (!doc.meshes?.length) return;
    const hasBin = binStart <= b.length && view.getUint32(binStart - 4, true) === 0x004e4942;
    const refs = [];
    for (const [ix, im] of (doc.images || []).entries()) {
      const bv = doc.bufferViews?.[im.bufferView];
      if (!hasBin || !bv || bv.buffer !== 0 || !im.mimeType?.startsWith('image/')) continue;
      const off = bv.byteOffset || 0;
      if (off + bv.byteLength > b.length - binStart) continue;
      const original = asURL(b.subarray(binStart + off, binStart + off + bv.byteLength), im.mimeType);
      if (!textures.has(original))
        textures.set(original, { name: im.name || '模型贴图', raw, url: original, mime: im.mimeType });
      refs.push({ ix, asset: textures.get(original) });
    }
    const entry = {
      name: aliases.get(raw)?.join('、') || raw,
      kind: 'GLB',
      meshCount: doc.meshes.length,
      url,
      refs,
    };
    if (hasBin && !doc.images?.length && !doc.skins?.length && !doc.animations?.length) {
      const i = items.length;
      const file = String(i + 1).padStart(4, '0') + '-' + safe(raw) + '.glb';
      const a = { i, name: entry.name, raw, mime: 'model/gltf-binary', url,
        path: ['模型', file], resource: '__inline__/' + encodeURIComponent(raw) + '/' + file,
        creator: !!archive };
      contract.bind(a, raw);
      if (!a.binding && archive) {
        const key = raw.split('.').at(-1);
        const labels = [...(owners.get(key) || [])].join('、');
        a.name = (labels || doc.meshes[0].name || '模型') + ' · ' + key;
      }
      entry.name = a.name;
      entry.asset = a;
      items.push(a);
    }
    models.push(entry);
    return (entry.previewURL = (changes) => {
      if (entry.asset && changes.has(entry.asset.i)) return changes.get(entry.asset.i);
      if (!refs.some((r) => changes.has(r.asset.i))) return null;
      const next = JSON.parse(JSON.stringify(doc)),
        parts = [b.slice(binStart, binStart + view.getUint32(binStart - 8, true))];
      let size = parts[0].length;
      // Keep other geometry, animations and shared buffer views intact. New views are 4-byte aligned.
      for (const { ix, asset } of refs)
        if (changes.has(asset.i)) {
          const data = bytes(changes.get(asset.i)),
            pad = (4 - (size % 4)) % 4;
          parts.push(new Uint8Array(pad), data);
          size += pad;
          next.images[ix].bufferView = next.bufferViews.length;
          next.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: data.length });
          size += data.length;
        }
      next.buffers[0].byteLength = size;
      const json = encode(JSON.stringify(next)),
        js = (json.length + 3) & ~3,
        bs = (size + 3) & ~3;
      const out = new Uint8Array(28 + js + bs),
        v = new DataView(out.buffer);
      out.set(b.subarray(0, 12));
      v.setUint32(8, out.length, true);
      v.setUint32(12, js, true);
      v.setUint32(16, 0x4e4f534a, true);
      out.fill(32, 20, 20 + js);
      out.set(json, 20);
      v.setUint32(20 + js, bs, true);
      v.setUint32(24 + js, 0x004e4942, true);
      let pos = 28 + js;
      for (const part of parts) {
        out.set(part, pos);
        pos += part.length;
      }
      return asURL(out, 'model/gltf-binary');
    });
  }
  function value(text, name, raw = name, { depth = 0, audioLabel } = {}) {
    if (typeof text !== 'string') return;
    const glb = /^(data:[^,]*;base64,)?(?=Z2xURg)/i.exec(text);
    if (glb) {
      try {
        const prefix = glb[1] || '',
          edit = model('data:model/gltf-binary;base64,' + text.slice(prefix.length), raw);
        if (edit)
          return (changes) => {
            const result = edit(changes);
            return result == null ? null : prefix + result.split(',')[1];
          };
      } catch {
        return;
      }
    }
    if (depth < 8 && /^\s*[[{]/.test(text) && /(?:data:|base64)/i.test(text)) {
      let doc;
      try {
        doc = JSON.parse(text);
      } catch {
        return;
      }
      const patches = [],
        stack = [[doc, name, []]];
      while (stack.length) {
        const [node, parent, path] = stack.pop();
        for (const [k, v] of Object.entries(node)) {
          const full = parent + '.' + k,
            p = [...path, k];
          if (typeof v === 'string') {
            const hint = audioFields.test(k) && (node.label || node.name || node.title);
            const fn = value(v, full, full, { depth: depth + 1, audioLabel: hint });
            if (fn) patches.push([p, fn]);
          } else if (v && typeof v === 'object') stack.push([v, full, p]);
        }
      }
      if (patches.length)
        return (changes) => {
          let updated;
          for (const [p, fn] of patches) {
            const v = fn(changes);
            if (v == null) continue;
            updated ||= JSON.parse(text);
            let obj = updated;
            for (const k of p.slice(0, -1)) obj = obj[k];
            obj[p.at(-1)] = v;
          }
          return updated ? JSON.stringify(updated) : null;
        };
      return;
    }
    const header = /^data:((?:image|audio)\/[\w.+-]+)(;base64)?,/i.exec(text);
    let url,
      mime,
      bare = false;
    if (header) {
      mime = header[1].toLowerCase();
      try {
        if (header[2]) {
          if (!/^[A-Za-z0-9+/\s_-]+=*$/.test(text.slice(header[0].length))) return;
          const payload = text
            .slice(header[0].length)
            .replace(/\s/g, '')
            .replace(/-/g, '+')
            .replace(/_/g, '/');
          url = 'data:' + mime + ';base64,' + payload;
          atob(payload);
        } else url = asURL(encode(decodeURIComponent(text.slice(header[0].length))), mime);
      } catch {
        return;
      }
    } else {
      if (
        text.length < 16 ||
        !/^(?:iVBOR|\/9j\/|UklGR|R0lGO|T2dn|SUQz|UklG|ZkxhQ|AAABAA|Qk[0-9A-Za-z]|PHN2Z|\/\/[uPt])/i.test(text)
      )
        return;
      try {
        const data = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
        mime = types[format(data)];
        if (!mime) return;
        url = asURL(data, mime);
        bare = true;
      } catch {
        return;
      }
    }
    const i = items.length,
      file = String(i + 1).padStart(4, '0') + '-' + safe(name) + '.' + ext(mime);
    const a = {
      i,
      name: aliases.get(raw)?.join('、') || raw,
      raw,
      mime,
      path: [mime.startsWith('image/') ? '图片' : '音频', file],
      url,
      resource: '__inline__/' + encodeURIComponent(entry) + '/' + file,
    };
    contract.bind(a, raw);
    if (mime.startsWith('audio/') && typeof audioLabel === 'string' && audioLabel.length <= 200)
      a.audioLabel = audioLabel;
    if (!a.binding && owners.has(raw)) a.name = [...owners.get(raw)].join("、") + " · " + raw;
    items.push(a);
    return (changes) => (changes.has(i) ? (bare ? changes.get(i).split(',')[1] : changes.get(i)) : null);
  }
  function add(start, end, fn, serialize) {
    if (fn)
      (target || edits).push({
        start,
        end,
        get: (map) => {
          const v = fn(map);
          return v == null ? null : serialize(v);
        },
      });
  }
  function script(code, offset, json) {
    if (!/data:|\bmanifest\s*=|Z2xURg|(?:iVBOR|UklGR|\/9j\/|T2dn|SUQz)/i.test(code)) return;
    const table = htmlTable(code, value, newSlots);
    if (table) {
      add(offset, offset + code.length, table, (text) => text);
      return;
    }
    let ast;
    try {
      ast = acorn.parse(json ? '(' + code + '\n)' : code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowReturnOutsideFunction: true,
      });
    } catch {
      try {
        ast = acorn.parse(code, {
          ecmaVersion: 'latest',
          sourceType: 'script',
          allowReturnOutsideFunction: true,
        });
      } catch {
        return;
      }
    }
    function literal(n, depth = 0) {
      if (depth > 64) return null;
      if (n.type === 'Literal') return typeof n.value === 'string' ? n.value : null;
      if (n.type === 'TemplateLiteral' && !n.expressions.length) return n.quasis[0].value.cooked;
      if (n.type === 'BinaryExpression' && n.operator === '+') {
        const a = literal(n.left, depth + 1),
          b = literal(n.right, depth + 1);
        if (a != null && b != null) return a + b;
      }
      return null;
    }
    const audioHints = new WeakMap();
    const slots = [],
      stack = [[ast, 'media', null]];
    while (stack.length) {
      const [n, parent, outer] = stack.pop();
      if (
        n.type === 'VariableDeclarator' &&
        n.id?.name === 'manifest' &&
        n.init?.type === 'ObjectExpression'
      ) {
        try {
          const catalog = JSON.parse(code.slice(n.init.start, n.init.end));
          if (catalog?.paths && catalog?.values) catalogs.push(catalog);
        } catch {
          /* Other playables can use arbitrary JS in a variable named manifest. */
        }
      }
      const key = (k) => k?.name ?? k?.value;
      // Static object descriptors may name an inline src/url, or point to
      // a separate payload keyed by SHA-256. Never evaluate game expressions.
      if (n.type === 'ObjectExpression') {
        const field = (pattern) => n.properties.find((p) => !p.computed && pattern.test(key(p.key)))?.value;
        const label = field(/^(?:label|name|title)$/)?.value;
        if (typeof label === 'string' && label && label.length <= 200) {
          const payload = field(audioFields);
          if (payload) audioHints.set(payload, label);
          const hash = field(/^sha256$/)?.value;
          if (typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash)) {
            const previous = audioLabels.get(hash);
            audioLabels.set(hash, previous === undefined || previous === label ? label : null);
          }
        }
      }
      const name = String(
        (n.type === 'Property'
          ? key(n.key)
          : n.type === 'VariableDeclarator'
            ? key(n.id)
            : n.type === 'AssignmentExpression'
              ? key(n.left?.property || n.left)
              : null) ?? parent,
      );
      const t = literal(n);
      if (t !== null) {
        slots.push([n, t, name, outer]);
        continue;
      }
      for (const [k, v] of Object.entries(n)) {
        if (
          ['key', 'id', 'property', 'source', 'left'].includes(k) &&
          !(k === 'left' && n.type !== 'AssignmentExpression')
        )
          continue;
        if (Array.isArray(v)) {
          for (const child of v) if (child?.type) stack.push([child, name, parent]);
        } else if (v?.type) stack.push([v, name, n.type === 'Property' ? parent : outer]);
      }
    }
    for (const [n, t, name, outer] of slots.sort((a, b) => a[0].start - b[0].start)) {
      const fn = value(t, name, name === 'url' && outer ? outer : name, { audioLabel: audioHints.get(n) });
      add(offset + n.start - (json ? 1 : 0), offset + n.end - (json ? 1 : 0), fn, quote);
    }
  }
  // Styles, markup attributes and script literals are scanned in document order.
  const identity = (x) => x,
    attr = (tag, k) =>
      new RegExp('\\s' + k + '\\s*=\\s*(?:"([^"]*)"|\\x27([^\\x27]*)\\x27|([^\\s>]+))', 'i')
        .exec(tag)
        ?.slice(1)
        .find((v) => v !== undefined);
  const media = /data:(?:(?:image|audio)\/[\w.+-]+;base64,|[\w.+/-]+;base64,(?=Z2xURg))[A-Za-z0-9+/]+=*/gi;
  const tags = /<!--[\s\S]*?-->|<\/audio\s*>|<([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  let audioOwner;
  for (let hit; (hit = tags.exec(html)); ) {
    if (hit[0].startsWith('</')) audioOwner = undefined;
    if (!hit[1]) continue;
    const tag = hit[0],
      id = attr(tag, 'id'),
      kind = hit[1].toLowerCase();
    const label =
      kind === 'audio' || kind === 'source'
        ? attr(tag, 'aria-label') ||
          attr(tag, 'title') ||
          attr(tag, 'data-name') ||
          id ||
          (kind === 'source' && audioOwner)
        : undefined;
    if (kind === 'audio') audioOwner = label;
    if (!/^pc-(online-media|creator-media|standalone-resources|resource-)/.test(id || '')) {
      for (const a of tag.matchAll(/([^\s=<>]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g)) {
        const start = hit.index + a.index + a[0].indexOf(a[2]);
        for (const m of a[2].matchAll(media)) {
          const fn = value(m[0], id || a[1], undefined, { audioLabel: label });
          add(start + m.index, start + m.index + m[0].length, fn, identity);
        }
      }
    }
    if (kind !== 'script' && kind !== 'style') continue;
    const close = new RegExp('</' + kind + '\\s*>', 'ig');
    close.lastIndex = tags.lastIndex;
    const end = close.exec(html);
    if (!end) continue;
    const start = tags.lastIndex,
      body = html.slice(start, end.index),
      type = attr(tag, 'type') || '';
    if (kind === 'style') {
      for (const m of body.matchAll(media))
        add(start + m.index, start + m.index + m[0].length, value(m[0], id || 'style'), identity);
    } else if (
      !attr(tag, 'src') &&
      !/^pc-(online-media|creator-media|standalone-resources|resource-)/.test(id || '') &&
      (!type || /module|javascript|ecmascript|json/i.test(type))
    )
      script(body, start, /json$/i.test(type));
    tags.lastIndex = close.lastIndex;
  }
  // A V2 Creator archive stores JS as compressed binary. Parse literals without
  // executing game code, and retain offsets relative to their own module.
  if (archive) {
    for (const [path, code] of archive.files) {
      if (/^(?:cocos-js|engine)\//.test(path)) continue;
      target = [];
      script(code, 0, /\.json$/i.test(path));
      if (target.length) nested.set(path, target);
    }
    target = null;
  }
  const embedded = new Map();
  for (const item of items) {
    if (item.mime.startsWith('audio/') && item.name === item.raw && audioLabels.get(item.raw))
      item.audioLabel ||= audioLabels.get(item.raw);
    embedded.set(item.url, embedded.has(item.url) ? null : item);
  }
  const separate = [];
  for (const a of textures.values()) {
    const inline = embedded.get(a.url);
    if (inline) {
      for (const m of models) for (const ref of m.refs) if (ref.asset === a) ref.asset = inline;
      continue;
    }
    a.i = items.length;
    a.path = ['图片', a.name + '.' + ext(a.mime)];
    items.push(a);
    separate.push(a);
  }
  collectCocosModels();
  const ready = Promise.all(
    separate.map(async (a) => {
      const hash = await digest(bytes(a.url)),
        file = '图片-' + hash.slice(-12) + '.' + ext(a.mime);
      a.resource = '__online__/' + (await digest(encode('blob:pc-media-sha256/' + hash))) + '/' + file;
      a.path = ['图片', file];
    }),
  );
  function rewrite(source, list, changes) {
    const pieces = [];
    let pos = 0;
    for (const e of list) {
      const replacement = e.get(changes);
      if (replacement == null) continue;
      pieces.push(source.slice(pos, e.start), replacement);
      pos = e.end;
    }
    return pieces.join('') + source.slice(pos);
  }
  function render(changes) {
    if (!changes.size) return html;
    newSlots.clear();
    let output = rewrite(html, edits, changes);
    if (archive) {
      const changed = new Map();
      for (const [name, list] of nested) {
        const source = archive.files.get(name);
        const replacement = rewrite(source, list, changes);
        if (source !== replacement) changed.set(name, replacement);
      }
      output = archive.render(changed, output);
    }
    return contract.render(output, changes, newSlots);
  }
  return { items, models, ready, render, contract };
};
