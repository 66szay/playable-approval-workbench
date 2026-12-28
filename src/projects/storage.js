import { guide, launcher, localVersion } from '../../companion/cocos-contract.js';
import { encode, hash, makeZip, openZip, limits, textDecoder } from '../knowledge/zip.js';
import { addVersion, contents, now, validate, checksum, short, locate, putContent } from './model.js';
import { outputName } from '../storage/exports.js';
import { isStageLink, stageLinkTarget, stagePreview } from '../source/stages.js';

const NAME = 'project.json',
  FOLDER = '.workbench';
const conflict = '工程已在其他窗口或工具中更改。请先备份当前内容，再重新打开工程。';
let connection;
async function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const req = indexedDB.open('playable-projects-v1', 1);
      req.onupgradeneeded = () => {
        for (const store of ['catalog', 'objects']) req.result.createObjectStore(store);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(Error('请关闭旧版工作台后重试'));
    });
    connection.catch(() => {
      connection = null;
    });
  }
  return connection;
}
async function transaction(stores, mode, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result, error;
    const fail = (e) => {
      error = e;
      tx.abort();
    };
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(error || tx.error || Error('本地工程保存失败'));
    try {
      result = run((name) => tx.objectStore(name), fail);
    } catch (e) {
      fail(e);
    }
  });
}
const lookup = (key) => transaction(['catalog'], 'readonly', (s) => s('catalog').get(key));
export const recentProjects = async () => {
  const rows = await transaction(['catalog'], 'readonly', (s) => s('catalog').getAll());
  const onDisk = new Set(rows.filter((r) => r.folder).map((r) => r.id));
  return rows.filter((r) => r.folder || !onDisk.has(r.id)).sort((a, b) => b.last.localeCompare(a.last));
};
export const forgetFolder = (key) => {
  if (!key.startsWith('disk:')) throw Error('只能移除目录快捷方式');
  return transaction(['catalog'], 'readwrite', (s) => s('catalog').delete(key));
};
const summary = (ref, doc) => ({
  key: ref.key,
  id: doc.id,
  folder: ref.folder,
  sourceFolder: ref.sourceFolder,
  ignoredBuilds: ref.ignoredBuilds,
  nativeKey: ref.folder?.nativeKey,
  name: doc.name,
  engine: doc.engine,
  last: now(),
  updatedAt: doc.updatedAt,
  archived: doc.archived,
  example: !!doc.example,
  count: doc.versions.length,
  drafts: doc.drafts.length,
  base: doc.current ? locate(doc, doc.current).version.title : '尚无版本',
  ...(ref.folder ? {} : { doc }),
});
async function remember(ref) {
  try {
    await transaction(['catalog'], 'readwrite', (s) => s('catalog').put(summary(ref, ref.doc), ref.key));
    ref.warning = '';
  } catch {
    ref.warning = '工程已保存到目录，当前浏览器不能记住此目录。下次请重新选择。';
  }
}
export function newStore(doc, folder = null) {
  return { doc, folder, key: (folder ? 'disk:' : 'browser:') + doc.id, stamp: null };
}
export async function browserExists(id) {
  return !!(await lookup('browser:' + id));
}
export async function ensureDirectoryAccess(folder) {
  if (!folder?.getDirectoryHandle) throw Error('请重新选择工程根目录');
  const options = { mode: 'readwrite' };
  if (
    (await folder.queryPermission(options)) !== 'granted' &&
    (await folder.requestPermission(options)) !== 'granted'
  )
    throw Error('工程目录未授权。请重新打开目录，或下载工程备份。');
}
function parseManifest(bytes) {
  if (bytes.length > limits.manifest) throw Error('工程清单过大');
  let parsed;
  try {
    parsed = JSON.parse(textDecoder.decode(bytes));
  } catch {
    throw Error('无法读取工程清单 project.json');
  }
  return validate(parsed);
}
async function getFile(dir, name) {
  const file = await (await dir.getFileHandle(name)).getFile();
  if (file.size > limits.file) throw Error('文件超出限额 · ' + name);
  return new Uint8Array(await file.arrayBuffer());
}
export function nativeDirectory(action, previousKey) {
  const pipe = window.chrome.webview;
  return new Promise((resolve, reject) => {
    function receive(event) {
      if (event && !['projectParent', 'warning'].includes(event.data?.type)) return;
      clearTimeout(timer);
      pipe.removeEventListener('message', receive);
      const folder = event?.additionalObjects?.[0];
      if (folder) {
        folder.nativeKey = previousKey || event.data.key + '/';
        resolve(folder);
      } else if (event?.data?.cancelled) reject(new DOMException('取消', 'AbortError'));
      else reject(Error(event?.data?.message || '无法访问目录，请重新打开工程目录'));
    }
    const timer = setTimeout(receive, action.startsWith('pick') ? 300000 : 8000);
    pipe.addEventListener('message', receive);
    pipe.postMessage(action);
  });
}

export async function projectDirectory(parent, name) {
  await ensureDirectoryAccess(parent);
  const base = Array.from(name).slice(0, 76).join('');
  for (let n = 0; n < 1000; n++) {
    const label = outputName(base, n);
    try {
      await parent.getDirectoryHandle(label);
    } catch (e) {
      if (e.name === 'TypeMismatchError') continue;
      if (e.name !== 'NotFoundError') throw e;
      const folder = await parent.getDirectoryHandle(label, { create: true });
      if (parent.nativeKey) folder.nativeKey = parent.nativeKey + folder.name;
      return folder;
    }
  }
  throw Error('同名工程过多，请更换名称或父目录');
}

async function isStarter(file) {
  const starter = encode(window.reviewPackage.blank);
  if (file.size !== starter.length) return false;
  return (await hash(new Uint8Array(await file.arrayBuffer()))) === (await hash(starter));
}

export async function addStarter(doc, blobs, existingFolder) {
  if (doc.current || doc.archived) return false;
  // Only upgrade an empty manifest if its entry is still the original workbench page.
  if (existingFolder) {
    const entry = await existingFolder.getFileHandle('index.html');
    if (!(await isStarter(await entry.getFile()))) return false;
  }
  const file = await putContent(blobs, window.reviewPackage.blank);
  addVersion(
    doc,
    { title: '初始版本', kind: 'starter', source: '空白工程 · 内置演示页' },
    [{ ...file, name: 'index.html', paths: ['index.html'] }],
  );
}

async function scaffold(ref, doc, firstImport = false) {
  const dir = ref.folder;
  await dir.getDirectoryHandle('inbox', { create: true });
  async function seed(name, content, replaceStarter = false) {
    let handle;
    try {
      handle = await dir.getFileHandle(name);
      if (!replaceStarter || !(await isStarter(await handle.getFile()))) return;
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
    const bytes = await content();
    if (!bytes) return; // An unresolved legacy shortcut must not become the development entry.
    const existing = !!handle;
    handle ??= await dir.getFileHandle(name, { create: true });
    await writeFile(handle, bytes, async (file) => {
      if (existing ? !(await isStarter(file)) : file.size) throw Error(conflict);
    });
    if ((await hash(await getFile(dir, name))) !== (await hash(bytes)))
      throw Error('开发文件写入校验失败 · ' + name);
  }
  await seed(
    'index.html',
    async () => (doc.current ? (await readPlayable(ref, doc, doc.current))?.bytes : encode(window.reviewPackage.blank)),
    firstImport,
  );
  if (doc.engine === 'cocos' && doc.cocosLocal === localVersion && doc.versions.length === 1 &&
      doc.versions[0].kind === 'starter' && ref.stamp === null) {
    const source = encode(launcher(doc.id));
    const digest = await hash(source);
    await seed('CocosLocal.ps1', () => source);
    await seed('AGENTS.md', () => encode(guide.replace('__LAUNCHER_SHA__', digest)));
  }
  await seed('build.json', () => encode(JSON.stringify({ entry: 'index.html', checks: [] }, null, 2) + '\n'));
}

// Accept only appended script versions. Other writers still use conflict recovery.
export async function scriptUpdate(ref, previousStamp) {
  const meta = await ref.folder.getDirectoryHandle(FOLDER);
  const file = await (await meta.getFileHandle(NAME)).getFile();
  const stamp = file.lastModified + '-' + file.size;
  if (stamp === previousStamp || file.size > limits.manifest) return { stamp };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await hash(bytes);
  if (ref.stamp === digest) return { stamp };
  const doc = parseManifest(bytes);
  const old = ref.doc;
  const added = doc.versions.slice(old.versions.length);
  if (
    doc.id !== old.id ||
    doc.generation <= old.generation ||
    !added.length ||
    !added.every((v) => v.kind === 'script' || (v.kind === 'git' && v.gitCommit)) ||
    old.versions.some((v, i) => v.id !== doc.versions[i].id)
  )
    return { stamp };
  return { stamp, doc, digest };
}

// The registration script can finish between a keystroke and the next watch
// tick. Only retry review/draft writes on an otherwise unchanged manifest.
// Competing edits, changed packages and other writers retain conflict recovery.
function mergeRegisteredReview(base, local, registered) {
  const { drafts, records, thumbnails } = local;
  const additions = { drafts, records, ...(thumbnails && { thumbnails }) };
  if (JSON.stringify(local) !== JSON.stringify({ ...base, ...additions })) return null;
  const prior = {
    ...registered,
    generation: base.generation,
    updatedAt: base.updatedAt,
    current: base.current,
    versions: registered.versions.slice(0, base.versions.length),
    log: registered.log.slice(0, base.log.length),
  };
  if (JSON.stringify(prior) !== JSON.stringify(base)) return null;
  return { ...registered, ...additions };
}

export async function openFolder(folder) {
  await ensureDirectoryAccess(folder);
  try {
    const root = await folder.getDirectoryHandle(FOLDER);
    const bytes = await getFile(root, NAME);
    const ref = newStore(parseManifest(bytes), folder);
    ref.stamp = await hash(bytes);
    const previous = await lookup(ref.key).catch(() => null);
    if (previous?.folder) {
      if (await previous.folder.isSameEntry(folder)) {
        ref.sourceFolder = previous.sourceFolder;
        ref.ignoredBuilds = previous.ignoredBuilds;
      } else if (!confirm('此工程在另一目录已有记录。将最近工程指向当前目录？原目录仍会保留。'))
        throw new DOMException('取消', 'AbortError');
    }
    try {
      await scaffold(ref, ref.doc);
    } catch (e) {
      await remember(ref);
      ref.warning = '开发目录未配齐，请检查工程文件并重新打开 · ' + e.message;
      return ref;
    }
    await remember(ref);
    return ref;
  } catch (e) {
    if (e.name === 'NotFoundError')
      throw Error('目录中没有 .workbench/project.json。旧项目请用「导入已有项目」。');
    throw e;
  }
}
export async function openRecent(key) {
  const row = await lookup(key);
  if (!row) throw Error('此工程已移除，请重新打开');
  if (row.folder) {
    if (row.nativeKey && window.chrome?.webview)
      return openFolder(await nativeDirectory('recentProject/' + row.nativeKey, row.nativeKey));
    if (document.body.hasAttribute('data-native')) {
      const dir = await nativeDirectory('pickRoot');
      if (!(await row.folder.isSameEntry(dir))) throw Error('请使用「打开工程目录」打开其他工程');
      return openFolder(dir);
    }
    return openFolder(row.folder);
  }
  const ref = newStore(validate(row.doc));
  if (ref.key !== key) throw Error('工程标识不一致');
  // Never write a stale browser manifest back just to update "recently opened".
  await transaction(['catalog'], 'readwrite', (s) => {
    const store = s('catalog'),
      request = store.get(key);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, last: now() }, key);
    };
  });
  return ref;
}
export async function objectBytes(ref, digest, size) {
  if (!checksum.test(digest)) throw Error('文件摘要无效');
  let bytes;
  try {
    if (ref.folder) {
      const meta = await ref.folder.getDirectoryHandle(FOLDER);
      bytes = await getFile(await meta.getDirectoryHandle('objects'), digest);
    } else {
      const blob = await transaction(['objects'], 'readonly', (s) => s('objects').get([ref.doc.id, digest]));
      if (blob) bytes = new Uint8Array(await blob.arrayBuffer());
    }
  } catch (e) {
    if (e.name !== 'NotFoundError') throw e;
  }
  if (!bytes) throw Error('工程缺件 · ' + short(digest) + '，请在工程设置中重新关联');
  if (bytes.length !== size || (await hash(bytes)) !== digest)
    throw Error('包体校验失败 · ' + short(digest) + '，文件已变化');
  return bytes;
}
export const readContent = (ref, file) => objectBytes(ref, file.sha256, file.size);

// Older scanners archived stage-previews/*.stage.html as separate builds.
// Resolve against the exact sibling path in the same project or ZIP only.
// Keep the original shortcuts and their history available for backup.
export async function readPlayable(ref, doc, packageId) {
  const { version, item } = locate(doc, packageId);
  const bytes = await readContent(ref, item);
  if (!isStageLink(item.name, bytes)) return { version, item, bytes };
  const target = stageLinkTarget(bytes);
  if (!target) return;
  const paths = new Set();
  for (const path of item.paths) {
    const dir = /^(.*[!/])?stage-previews\/[^!/]+$/i.exec(path);
    if (dir) paths.add((dir[1] || '') + target.name);
  }
  if (!paths.size) return;
  for (let i = doc.versions.length - 1; i >= 0; i--) {
    const version = doc.versions[i];
    const matches = version.packages.filter((p) => p.paths.some((path) => paths.has(path)));
    if (!matches.length) continue;
    if (matches.length !== 1) return;
    const [item] = matches;
    const bytes = await readContent(ref, item);
    if (isStageLink(item.name, bytes)) return;
    if (!stagePreview(bytes, target.id).active) return;
    return { version, item, bytes, stageId: target.id };
  }
}

async function writeFile(handle, data, check) {
  const writer = await handle.createWritable({ mode: 'exclusive' });
  try {
    if (check) await check(await handle.getFile());
    await writer.write(data);
    await writer.close();
  } catch (e) {
    await writer.abort().catch(() => {});
    throw e;
  }
}
async function saveDisk(ref, doc, blobs, old, progress, gitUpdate) {
  const session = ref.gitSession;
  const meta = await ref.folder.getDirectoryHandle(FOLDER, { create: true });
  const unlocked = async () => {
    try {
      await meta.getFileHandle('.registering');
      throw Error('外部脚本正在登记构建。请稍后重新读取工程。');
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
    }
  };
  await unlocked();
  const check = async (file) => {
    await unlocked();
    if (ref.stamp === null) {
      if (file.size) throw Error('此目录已有工作台工程。请打开原工程或另选目录。');
    } else if (
      !file.size ||
      file.size > limits.manifest ||
      (await hash(new Uint8Array(await file.arrayBuffer()))) !== ref.stamp
    )
      throw Error(conflict);
  };
  if (ref.stamp === null) {
    try {
      await meta.getFileHandle(NAME);
      throw Error('此目录已有工作台工程记录。请用「打开工程」继续，或更改保存目录。');
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
    }
  } else {
    await check(await (await meta.getFileHandle(NAME)).getFile());
  }
  const objects = await meta.getDirectoryHandle('objects', { create: true });
  const work = [...contents(doc)].filter(([sha]) => blobs.has(sha) || !old.has(sha));
  let finished = 0,
    cursor = 0,
    failure;
  async function writeObject(sha, size) {
    const blob = blobs.get(sha);
    const handle = await objects.getFileHandle(sha, { create: !!blob });
    const file = await handle.getFile();
    if (!file.size && blob) {
      await writeFile(handle, blob, async (current) => {
        if (current.size) throw Error(conflict);
      });
    }
    const stored = await handle.getFile();
    if (stored.size !== size || (await hash(new Uint8Array(await stored.arrayBuffer()))) !== sha)
      throw Error('目录中已有损坏的文件 · ' + short(sha) + '，请先移走损坏的副本');
    progress?.(++finished, work.length);
  }
  async function worker() {
    while (!failure && cursor < work.length) {
      const [digest, size] = work[cursor++];
      try {
        await writeObject(digest, size);
      } catch (e) {
        failure = e;
      }
    }
  }
  progress?.(0, work.length);
  await Promise.all(Array.from({ length: Math.min(3, work.length) }, worker));
  if (failure) throw failure;
  await unlocked();
  const firstImport =
    doc.current &&
    doc.current !== ref.doc.current &&
    (!ref.doc.current || (ref.doc.versions.length === 1 && ref.doc.versions[0].kind === 'starter')) &&
    locate(doc, doc.current).version.kind !== 'starter';
  if (ref.stamp === null || firstImport) await scaffold(ref, doc, ref.stamp !== null);
  // A directory handle or an old commit hash never authorizes Git operations.
  // Offline saves follow the ordinary object/manifest path, without a backlog.
  const online = session?.active() && !doc.gitDisabled && ref.stamp !== null;
  if (gitUpdate && !online) throw Error('当前工程的协同连接已断开');
  const added = doc.versions.slice(ref.doc.versions.length);
  if (online && (gitUpdate || (ref.git?.repository !== false && added.some((v) => !v.gitCommit)))) {
    const { stamp } = await session.request('-save', { doc, init: false, stamp: ref.stamp, ...gitUpdate });
    const saved = await getFile(meta, NAME);
    if (await hash(saved) !== stamp) throw Error(conflict);
    Object.assign(doc, parseManifest(saved));
    ref.stamp = stamp;
    return;
  }
  const manifest = encode(JSON.stringify(doc, null, 2) + '\n');
  if (manifest.length > limits.manifest) throw Error('工程清单过大');
  const target = await meta.getFileHandle(NAME, { create: ref.stamp === null });
  await writeFile(target, manifest, check);
  const stamp = await hash(manifest);
  if ((await hash(await getFile(meta, NAME))) !== stamp) throw Error(conflict);
  ref.stamp = stamp;
}
async function saveBrowser(ref, doc, blobs, old) {
  const content = contents(doc);
  for (const digest of content.keys())
    if (!old.has(digest) && !blobs.has(digest)) throw Error('缺少待保存原件');
  await transaction(['catalog', 'objects'], 'readwrite', (s, fail) => {
    const catalog = s('catalog'),
      objects = s('objects');
    const test = catalog.get(ref.key);
    test.onsuccess = () => {
      try {
        if ((test.result?.doc?.generation ?? 0) !== ref.doc.generation) throw Error(conflict);
        for (const [sha, blob] of blobs) if (content.has(sha)) objects.put(blob, [doc.id, sha]);
        // Only retired transient drafts and snapshots are collectable. Versions and
        // frozen evidence always keep their digest in content.
        for (const digest of old.keys()) if (!content.has(digest)) objects.delete([doc.id, digest]);
        catalog.put(summary(ref, doc), ref.key);
      } catch (e) {
        fail(e);
      }
    };
  });
}
export async function commit(ref, doc, blobs = new Map(), progress, gitUpdate = null) {
  if (doc.id !== ref.doc.id || doc.generation !== ref.doc.generation) throw Error(conflict);
  const next = { ...doc, generation: doc.generation + 1, updatedAt: now() };
  delete next.gitPending;
  validate(next);
  const old = ref.doc.generation ? contents(ref.doc) : new Map();
  for (const [digest, blob] of blobs) {
    if (blob.size > limits.file || (await hash(new Uint8Array(await blob.arrayBuffer()))) !== digest)
      throw Error('待归档文件已变化');
  }
  const save = async () => {
    if (ref.doc.generation !== doc.generation) throw Error(conflict);
    if (ref.folder) {
      try {
        const created = ref.stamp === null;
        await saveDisk(ref, next, blobs, old, progress, gitUpdate);
        if (created) ref.justCreated = true;
      } catch (error) {
        if (error.message !== conflict || !ref.stamp) throw error;
        const external = await scriptUpdate(ref);
        const merged = external.doc && mergeRegisteredReview(ref.doc, doc, external.doc);
        if (!merged) throw error;
        const latest = { ...ref, doc: external.doc, stamp: external.digest };
        Object.assign(next, merged, { generation: merged.generation + 1, updatedAt: now() });
        validate(next);
        await saveDisk(latest, next, blobs, contents(external.doc), progress);
        ref.stamp = latest.stamp;
      }
    } else {
      progress?.(blobs.size, blobs.size);
      await saveBrowser(ref, next, blobs, old);
    }
    ref.doc = next;
    if (ref.folder) await remember(ref);
  };
  if (globalThis.navigator?.locks?.request) await navigator.locks.request('playable-project:' + doc.id, save);
  else await save();
  return ref;
}

export async function collectAll(ref, progress, store, transient = null) {
  const doc = transient?.doc || ref.doc;
  const all = contents(doc);
  let index = 0,
    total = 0;
  for (const [digest, size] of all) {
    total += size;
    if (total > limits.total || all.size > limits.files)
      throw Error('工程超过便携包限制，请直接保留工程目录');
    progress?.(++index, all.size);
    const pending = transient?.blobs.get(digest);
    const bytes = pending
      ? new Uint8Array(await pending.arrayBuffer())
      : await objectBytes(ref, digest, size);
    if (pending && (bytes.length !== size || (await hash(bytes)) !== digest))
      throw Error('待保存内容校验失败');
    await store(digest, bytes);
  }
  if (!transient && ref.doc !== doc) throw Error(conflict);
}
export async function backup(ref, progress, transient = null) {
  const zip = makeZip(),
    bytes = encode(JSON.stringify(validate(transient?.doc || ref.doc), null, 2) + '\n');
  zip.add(NAME, bytes, true);
  zip.add('project.sha256', encode(await hash(bytes)));
  await collectAll(ref, progress, (key, data) => zip.add('objects/' + key, data, true), transient);
  return zip.finish();
}
export async function unpackProject(blob, progress) {
  const zip = await openZip(blob);
  const bytes = await zip.get(NAME);
  if (textDecoder.decode(await zip.get('project.sha256')).trim() !== (await hash(bytes)))
    throw Error('工程清单指纹不匹配');
  const doc = parseManifest(bytes);
  const all = contents(doc),
    blobs = new Map();
  let index = 0;
  for (const [digest, size] of all) {
    progress?.(++index, all.size);
    const bytes = await zip.get('objects/' + digest);
    if (bytes.length !== size || (await hash(bytes)) !== digest)
      throw Error('工程包内的文件指纹不匹配 · ' + short(digest));
    blobs.set(digest, new Blob([bytes]));
  }
  return { doc, blobs };
}
async function emitDelivery(ref, delivery, emit) {
  const doc = ref.doc;
  const items = [];
  for (const row of delivery.items) {
    const { version, item } = locate(doc, row.packageId);
    const bytes = await readContent(ref, item);
    if (row.sha256 !== item.sha256 || version.id !== row.versionId) throw Error('交付单来源不一致');
    await emit(row.name, bytes);
    items.push({ ...row, version: version.title, seq: version.seq, branch: version.branch, spec: item.spec });
  }
  await emit(
    '交付清单.json',
    encode(
      JSON.stringify(
        {
          format: 'playable-delivery',
          schemaVersion: 1,
          projectId: doc.id,
          projectName: delivery.projectName || doc.name,
          id: delivery.id,
          seq: delivery.seq,
          title: delivery.title,
          at: delivery.at,
          items,
        },
        null,
        2,
      ),
    ),
  );
}
export async function deliveryZip(ref, delivery) {
  const zip = makeZip();
  await emitDelivery(ref, delivery, (name, bytes) => zip.add(name, bytes, true));
  return zip.finish();
}
export async function deliveryFolder(ref, delivery, progress) {
  const parent = await ref.folder.getDirectoryHandle('交付包', { create: true });
  const label = outputName('D' + String(delivery.seq).padStart(3, '0') + '-' + delivery.title);
  const dir = await parent.getDirectoryHandle(label, { create: true });
  const planned = new Set(['交付清单.json', ...delivery.items.map((item) => item.name)]);
  for await (const existing of dir.keys()) {
    if (!planned.has(existing)) throw Error('交付目录已有其他文件。已停止写入，避免混包。');
  }
  let written = 0;
  // The receipt is always written last. Retries reuse only byte-identical files.
  await emitDelivery(ref, delivery, async (name, bytes) => {
    progress?.(++written, planned.size);
    const digest = await hash(bytes);
    let handle;
    try {
      handle = await dir.getFileHandle(name);
    } catch (e) {
      if (e.name !== 'NotFoundError') throw e;
      handle = await dir.getFileHandle(name, { create: true });
      await writeFile(handle, bytes, async (file) => {
        if (file.size) throw Error('交付文件被外部更改');
      });
    }
    if ((await hash(await getFile(dir, name))) !== digest)
      throw Error('交付目录存在不同内容，已保留原文件 · ' + name);
  });
  return '交付包/' + label;
}
