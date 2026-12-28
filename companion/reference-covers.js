import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { check, digest, projectFile, sha } from './common.js';
import { distribution, install, workbenchManifest } from './project.js';
import { coverSource, readReference } from './references.js';
import { launchIsolatedBrowser } from './runner.js';
import { captureHtmlCover } from './reference-html-cover.js';
import { rasterSize } from './image-size.js';
import { referenceKind } from '../src/collaboration/reference-types.js';
import { isStageLink } from '../src/source/stages.js';

// A digest is not itself permission to read an object. Only saved packages
// in this binding's current manifest qualify, never drafts or review files.
function versionSource({ root, workbenchId }, hash) {
  check(digest(hash), '版本原件摘要无效');
  const doc = workbenchManifest(root);
  check(workbenchId && doc?.id === workbenchId, '工程已变化，请重新打开当前工程。', 'CONFLICT', 409);
  let item;
  for (const version of doc.versions) {
    if (version.kind === 'starter') continue;
    item = version.packages.find(
      (f) => f.sha256 === hash && !isStageLink(f.name) && !/\.standalone\.html?$/i.test(f.name),
    );
    if (item) break;
  }
  check(item, '此版本没有可用的试玩原件', 'NOT_FOUND', 404);
  const path = projectFile(root, '.workbench/objects/' + hash);
  const stat = lstatSync(path, { bigint: true });
  check(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(item.size), '归档原件无效', 'CONFLICT', 409);
  return {
    name: item.name,
    // Invalidate a hit on replacement without re-reading every large game on scroll.
    hash: [hash, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'),
    dependencies: [],
    valid: (ids) => ids.length === 0,
    async read(signal) {
      const bytes = await readFile(path, { signal });
      check(bytes.length === item.size && sha(bytes) === hash, '归档原件校验失败', 'CONFLICT', 409);
      check(!isStageLink(item.name, bytes), '阶段快捷入口没有独立封面', 'NOT_FOUND', 404);
      return { bytes };
    },
  };
}

// The cache is separate from project documents, conversations and the asset
// index. It is touched only by visible cards, never by startup or chat sync.
const caches = new WeakMap();
// A page closed during creation can leave the browser transport waiting for
// a lifecycle event that never arrives. Do not let it hold up the next card.
async function closeWithin(target, ms) {
  let timer;
  try {
    return await Promise.race([
      target.close().then(
        () => true,
        () => false,
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function cache(store) {
  if (caches.has(store)) return caches.get(store);
  const db = store.db;
  db.exec(
    'CREATE TABLE IF NOT EXISTS reference_covers (id TEXT PRIMARY KEY, hash TEXT, deps TEXT, mime TEXT, bytes BLOB)',
  );
  const statements = {
    get: db.prepare('SELECT * FROM reference_covers WHERE id=?'),
    put: db.prepare('INSERT OR REPLACE INTO reference_covers VALUES (?,?,?,?,?)'),
    drop: db.prepare('DELETE FROM reference_covers WHERE id=?'),
    trim: db.prepare(
      'DELETE FROM reference_covers WHERE rowid IN (SELECT rowid FROM (' +
        'SELECT rowid, SUM(length(bytes)) OVER (ORDER BY rowid DESC) AS total,' +
        'row_number() OVER (ORDER BY rowid DESC) AS rank FROM reference_covers' +
        ') WHERE total>25165824 OR rank>512)',
    ),
  };
  caches.set(store, statements);
  return statements;
}

// One browser is shared by bound projects, never a context, tab or file
// mapping. Serialize cold renders and close the idle process after a short burst.
export function createCoverPool(launch = launchIsolatedBrowser) {
  let browser,
    idle,
    tail = Promise.resolve();
  const jobs = new Map();
  const shutdown = new AbortController();
  async function stop() {
    clearTimeout(idle);
    const old = browser;
    browser = null;
    if (old) await closeWithin(old, 2500);
  }
  async function run(store, id, signal, getSource) {
    signal.throwIfAborted();
    const source = getSource();
    clearTimeout(idle);
    const kind = referenceKind(source.name);
    const used = new Set();
    let context;
    const interrupted = Promise.withResolvers();
    const cancel = () => interrupted.reject(signal.reason);
    try {
      const file = source.read ? await source.read(signal) : await readReference(store, id);
      signal.throwIfAborted();
      if (!browser?.isConnected()) browser = await launch(shutdown.signal);
      signal.throwIfAborted();
      signal.addEventListener('abort', cancel, { once: true });
      return await Promise.race([render(browser, file), interrupted.promise]);
    } finally {
      signal.removeEventListener('abort', cancel);
      if (context && !(await closeWithin(context, 1200))) await stop();
      if (!shutdown.signal.aborted) idle = setTimeout(stop, 6000).unref();
    }
    async function render(instance, file) {
      const created = await instance.newContext({
        viewport: { width: 400, height: 300 },
        serviceWorkers: 'block',
        acceptDownloads: false,
        permissions: [],
        offline: true,
      });
      if (signal.aborted) {
        await closeWithin(created, 1200);
        signal.throwIfAborted();
      }
      context = created;
      const page = await context.newPage();
      signal.throwIfAborted();
      const origin = 'https://reference.invalid';
      const allowed = new Set(source.dependencies.map((f) => f.id));
      page.setDefaultTimeout(10000);
      await context.routeWebSocket('**/*', (ws) => ws.close());
      await context.route('**/*', async (route) => {
        try {
          const req = route.request();
          if (signal.aborted || req.method() !== 'GET' || req.frame() !== page.mainFrame())
            return await route.abort();
          const url = req.url();
          if (url === origin + '/' && req.isNavigationRequest())
            return await route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
          const prefix = origin + '/deps/';
          const dep = url.startsWith(prefix) && url.slice(prefix.length);
          let body;
          if (url === origin + '/asset') body = file.bytes;
          else if (allowed.has(dep)) {
            used.add(dep);
            body = (await readReference(store, dep)).bytes;
          } else return await route.abort();
          await route.fulfill({ contentType: 'application/octet-stream', body });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      await page.goto(origin + '/');
      if (kind === 'model')
        await page.addScriptTag({
          content: await readFile(join(install, 'vendor/three/preview-0.171.0.js'), 'utf8'),
        });
      await page.addScriptTag({ content: await readFile(join(distribution, 'reference-cover.js'), 'utf8') });
      const image =
        kind === 'html'
          ? 'data:image/jpeg;base64,' + (await captureHtmlCover(page, file.bytes, signal)).toString('base64')
          : await page.evaluate((options) => window.referenceCover.render(options), {
              kind,
              name: source.name,
              dependencies: source.dependencies,
            });
      signal.throwIfAborted();
      const { bytes, mime, width, height } = rasterSize(image);
      check(width <= 512 && height <= 512 && bytes.length <= 262144, '缩略图尺寸无效');
      check(mime === 'image/jpeg' || mime === 'image/webp', '不支持的缩略图编码');
      const current = getSource();
      check(current.hash === source.hash && current.valid([...used]), '封面原件已变化');
      const sql = cache(store);
      store.tx(() => {
        sql.put.run(id, source.hash, JSON.stringify([...used]), mime, bytes);
        sql.trim.run();
      });
      return { bytes, mime, hit: false };
    }
  }
  function request(store, id, signal, getSource = () => coverSource(store, id)) {
    signal.throwIfAborted();
    const source = getSource();
    check(['html', 'image', 'video', 'model'].includes(referenceKind(source.name)), '此类型没有封面');
    const cached = cache(store).get.get(id);
    if (cached?.hash === source.hash && source.valid(JSON.parse(cached.deps)))
      return { bytes: cached.bytes, mime: cached.mime, hit: true };
    const key = store.project.id + '/' + id;
    let job = jobs.get(key);
    if (!job || job.controller.signal.aborted) {
      check(jobs.size < 32, '封面正在排队，请稍后重试。', 'BUSY', 429);
      job = { controller: new AbortController(), clients: 0 };
      jobs.set(key, job);
      const execute = () => {
        const active = AbortSignal.any([shutdown.signal, job.controller.signal, AbortSignal.timeout(32000)]);
        return run(store, id, active, getSource);
      };
      job.result = tail.then(execute).finally(() => {
        if (jobs.get(key) === job) jobs.delete(key);
      });
      tail = job.result.catch(() => {});
    }
    job.clients++;
    const leave = () => {
      if (!--job.clients) job.controller.abort();
    };
    signal.addEventListener('abort', leave, { once: true });
    return job.result.finally(() => signal.removeEventListener('abort', leave));
  }
  return {
    request,
    requestVersion(store, hash, signal) {
      return request(store, 'version:' + hash, signal, () => versionSource(store.project, hash));
    },
    async close() {
      shutdown.abort();
      await tail;
      await stop();
    },
  };
}

export function discardReferenceCover(store, id) {
  cache(store).drop.run(id);
}
