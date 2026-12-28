import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { createProject, loadRelease, entryStatus, readEntry, workbenchInfo, workbenchManifest } from './project.js';
import { createDiscovery, pickDirectory, resolveBinding } from './binding.js';
import { gitChanges, gitHistory, gitPreview } from './git-history.js';
import { saveGitVersion } from './git-save.js';
import { limits } from '../src/knowledge/zip.js';
import { Store } from './store.js';
import { ChatTabs } from './chat-tabs.js';
import { upload, download, thumbnail } from './attachments.js';
import {
  getReferenceDirectory, listReferences, readReference, removeReference, setReferenceDirectory, uploadReference,
} from './references.js';
import { Jobs, brief } from './jobs.js';
import { editorReview, editReview, listReviews, reviewScreenshot, submitReview, watchInbox } from './reviews.js';
import { saveSnapshot, summarize } from './snapshots.js';
import { serveMcp, dispatchTool } from './mcp.js';
import { codexBinary } from './codex-process.js';
import { check, clip, digest, fields, limit, secret, sameToken, object, sha } from './common.js';

async function openFolder(root) {
  check(process.platform === 'win32', '仅 Windows 支持直接打开工程文件夹。', 'UNSUPPORTED', 501);
  check(/^[a-z]:\\/i.test(root), '仅支持本机工程目录。');
  try {
    const explorer = spawn(join(process.env.SystemRoot, 'explorer.exe'), [root], {
      stdio: 'ignore',
      shell: false,
    });
    // Explorer may reuse an existing window or stay alive after the request.
    await once(explorer, 'spawn');
    explorer.unref();
  } catch {
    check(false, '无法启动 Windows 资源管理器。', 'OPEN_FAILED', 500);
  }
}

function send(res, data, status = 200) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function bytes(res, data, mime, name) {
  res.setHeader('Content-Type', mime);
  if (name) res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(name));
  res.setHeader('Content-Length', data.length);
  res.end(data);
}

async function read(req, size, binary = false) {
  check(!req.headers['content-encoding'], '不支持压缩的请求体');
  check(
    req.headers['content-length'] == null || Number(req.headers['content-length']) <= size,
    '请求过大',
    'LIMIT',
    413,
  );
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= size, '请求过大', 'LIMIT', 413);
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (binary) return data;
  check(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''), '需要 JSON 请求');
  let body;
  try {
    body = JSON.parse(data.toString('utf8'));
  } catch {
    check(false, 'JSON 格式无效');
  }
  check(object(body), '请求需要一个对象');
  return body;
}

export function locateService(project) {
  const file = join(project.home, 'runtime.json');
  check(existsSync(file), '请先为该工程启动协同工作台。');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  check(
    data.projectId === project.id && /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(data.origin),
    '本机连接信息无效',
  );
  return data;
}

export async function startService(options = {}, parent = null) {
  let resume;
  if (options.resume) {
    const root = resolve(options.resume);
    const info = workbenchInfo(root);
    check(info, '请指定包含 .workbench/project.json 的有效工程目录');
    resume = { ...info, folderName: basename(root) };
  }
  const project = createProject(options);
  const release = parent?.release ?? loadRelease();
  const cli = options.cli || codexBinary(options.codex, options.runningCodex);
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
    handleProtocols: () => 'wb-v2',
  });
  const sessions = new Map(),
    pairing = new Map(),
    challenges = new Map();
  const inline = options.browser === true && !options.desktop;
  // The protocol handler passes only a digest. The original page keeps the
  // verifier in memory and proves possession without navigating to a new URL.
  function authorize(challenge) {
    check(inline && !parent, '本服务不支持原页连接。', 'FORBIDDEN', 403);
    check(digest(challenge), '原页连接凭据格式无效。');
    challenges.set(challenge, { expiry: Date.now() + 120000 });
  }
  if (options.challenge !== undefined) authorize(options.challenge);
  const uiAdmin = secret(),
    cliToken = secret();
  const lock = join(project.home, 'runtime.json');
  const server = createServer((req, res) => {
    route(req, res).catch((e) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = clip(e.message, 850);
      send(res, { error: e.status ? e.code : 'WORKBENCH_ERROR', message }, e.status || 400);
    });
  });
  server.requestTimeout = 60000;
  server.headersTimeout = 15000;
  const host = '127.0.0.1';
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 43127, host, () => {
      server.removeListener('error', reject);
      done();
    });
  });
  const authority = host + ':' + server.address().port;
  const origin = 'http://' + authority;
  const appOrigin = parent?.origin ?? 'https://workbench.playable.invalid';
  const isApp = (value) => (!!parent || options.desktop === true) && value === appOrigin;
  const isUI = (value) => (!parent && value === origin) || isApp(value) || (inline && value === 'null');
  const discovery = inline && !parent ? createDiscovery(project, options) : null;
  let store,
    jobs,
    chats,
    recentReviews,
    watchStop,
    cleanup,
    closed = false;
  const warnings = [];
  let shared = [],
    expires = 0;
  const knowledge = () => {
    if (Date.now() >= expires) shared = [];
    return shared;
  };
  const children = new Map();
  let lastUsed = Date.now();
  let covers;
  const coverPool = () => parent ? parent.coverPool() :
    (covers ??= import('./reference-covers.js').then(({ createCoverPool }) => createCoverPool()));
  const service = {
    project, release, origin, server, link, close, knowledge, pair, idleSince, coverPool, hasWork,
    get chat() { return chats.last; },
  };
  function pair(audience = (parent || options.desktop) ? appOrigin : origin) {
    const key = secret();
    lastUsed = Date.now();
    pairing.set(key, { audience, expiry: lastUsed + 15 * 60000 });
    return { origin, key };
  }
  function link(edition = 'full') {
    return origin + (edition === 'lite' ? '/lite' : '/') + '#pair=' + pair().key;
  }
  function hasWork() {
    if (jobs.running || jobs.waiting.length || chats.busy) return true;
    for (const { child, closing } of children.values()) {
      if (!child || closing || child.hasWork()) return true;
    }
    return false;
  }
  function idleSince() {
    return sockets.clients.size || hasWork() ? null : lastUsed;
  }
  function retire(key, slot) {
    slot.closing = slot.child.close().finally(() => children.delete(key));
    return slot.closing;
  }
  function collectChildren() {
    // Keep recently visited projects warm without leaving an unbounded number
    // of SQLite handles, file watchers and Codex processes running.
    const idle = [...children.entries()]
      .filter(([, slot]) => !slot.closing && slot.child?.idleSince())
      .sort(([, a], [, b]) => b.child.idleSince() - a.child.idleSince());
    for (const [index, [key, slot]] of idle.entries()) {
      if (index < 4 && Date.now() - slot.child.idleSince() < 5 * 60000) continue;
      retire(key, slot).catch((error) => warn(error.message));
    }
  }
  async function bind(data, audience, bearer) {
    check(!parent && !options.desktop, '请从浏览器协同主页绑定工程', 'FORBIDDEN', 403);
    const root = audience === 'null'
      ? await discovery.resolve(data, bearer)
      : await resolveBinding(project, data, options);
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    const previous = children.get(key);
    if (previous?.closing) await previous.closing;
    else if (previous?.child && previous.child.project.workbenchId !== data.id) {
      check(previous.child.idleSince(), '同一目录的旧工程仍在使用，请先关闭原窗口', 'CONFLICT', 409);
      await retire(key, previous);
    }
    check(!closed, '服务已停止', 'OFFLINE', 503);
    let target = service;
    if (relative(project.root, root)) {
      let slot = children.get(key);
      if (!slot) {
        // Reserve the directory before awaiting listen(). Concurrent windows
        // reuse one project lock, each receiving a separate one-time key.
        slot = {};
        children.set(key, slot);
        const configuration = {
          project: root, port: 0, cli,
          dataDir: options.dataDir,
          browser: options.browser,
          openFolder: options.openFolder,
          pickReferenceDirectory: options.pickReferenceDirectory,
          processFactory: options.processFactory,
          verifier: options.verifier,
        };
        slot.start = startService(configuration, service).catch((error) => {
          children.delete(key);
          throw error;
        });
      }
      slot.child ??= await slot.start;
      target = slot.child;
    } else if (!project.workbenchId && !project.demo) {
      // A source directory may have been imported as a workbench project
      // after the launcher started. Refresh its entry and managed inbox.
      const updated = createProject(options);
      check(updated.id === project.id && updated.workbenchId === data.id, '工程目录已变化', 'CONFLICT', 409);
      watchStop();
      Object.assign(project, updated);
      watchStop = watchInbox(store, reviews, warn);
    }
    check(!closed, '服务已停止', 'OFFLINE', 503);
    const info = workbenchInfo(root);
    check(
      !relative(root, target.project.root) && info?.id === data.id && target.project.workbenchId === data.id,
      '工程清单已变化，请重新打开', 'CONFLICT', 409,
    );
    target.project.name = info.name;
    // Keep the parent page origin on the child, including when two windows
    // share one project service but use different launch methods.
    const packet = target.pair(audience);
    collectChildren();
    return packet;
  }
  function notify(type, value, owner) {
    if (closed) return;
    const message = JSON.stringify({ type, value });
    for (const ws of sockets.clients) {
      if (ws.readyState !== 1) continue;
      if (owner && owner !== chats.current(sessions.get(ws.authId))) continue;
      if (ws.bufferedAmount > 4 * limit.meta) ws.terminate();
      else ws.send(message);
    }
  }
  // Each paired window has its own focused tab. A background turn only
  // updates indicators in that window, never replaces its transcript.
  function changed(owner) {
    if (closed || !sockets.clients.size) return;
    const summary = chats.summary();
    let foreground, background;
    for (const ws of sockets.clients) {
      if (ws.readyState !== 1) continue;
      if (ws.bufferedAmount > 4 * limit.meta) ws.terminate();
      else if (chats.current(sessions.get(ws.authId)) === owner)
        ws.send(foreground ??= JSON.stringify({ type: 'chat', value: chats.state(owner, summary) }));
      else ws.send(background ??= JSON.stringify({ type: 'tabs', value: summary }));
    }
  }
  function reviews(events, session) {
    if (!events.length) return;
    jobs.invalidate();
    notify('events', events.slice(-15));
    chats.enqueue(events, session);
  }
  function warn(message) {
    if (warnings.at(-1) !== message) {
      warnings.push(clip(message, 300));
      if (warnings.length > 5) warnings.shift();
      notify('warning', warnings);
    }
  }
  const authUrl = origin + '/mcp';
  try {
    if (existsSync(lock)) {
      let prior;
      try {
        prior = locateService(project);
      } catch {}
      let alive = false;
      if (prior && Number.isSafeInteger(prior.pid) && prior.pid > 0) {
        try {
          process.kill(prior.pid, 0);
          alive = true;
        } catch (e) {
          alive = e.code === 'EPERM';
        }
      }
      check(!alive, '本工程已有协同服务。请先关闭原窗口的服务，或切换到其他开发目录。');
      unlinkSync(lock);
    }
    writeFileSync(
      lock,
      JSON.stringify({ origin, projectId: project.id, pid: process.pid, cliToken, uiAdmin,
        launcherStop: !parent && !options.desktop }),
      { flag: 'wx', mode: 0o600 },
    );
    store = new Store(project, (ids) => {
      recentReviews = null;
      notify('reviewState', ids);
    });
    jobs = new Jobs(store, release, notify, options.verifier);
    chats = new ChatTabs({ store, cli, notify, changed, endpoint: authUrl, processFactory: options.processFactory });
    Object.assign(service, { store, jobs });
    watchStop = watchInbox(store, reviews, warn);
  } catch (e) {
    await close();
    throw e;
  }

  function session(token, audience) {
    const current = sessions.get(token);
    if (!current || current.audience !== audience || current.expiry <= Date.now()) return false;
    current.expiry = Date.now() + 12 * 60 * 60000;
    return true;
  }
  cleanup = setInterval(() => {
    collectChildren();
    for (const map of [sessions, pairing, challenges])
      for (const [token, { expiry }] of map) if (expiry <= Date.now()) map.delete(token);
    for (const ws of sockets.clients) if (!sessions.has(ws.authId)) ws.terminate();
  }, 60000);
  cleanup.unref();
  server.on('upgrade', (req, socket, head) => {
    const [protocol, token, ...other] = (req.headers['sec-websocket-protocol'] || '').split(/,\s*/);
    if (
      req.headers.host !== authority ||
      req.url !== '/events' ||
      !isUI(req.headers.origin) ||
      protocol !== 'wb-v2' ||
      other.length ||
      sessions.get(token)?.launcher ||
      !session(token, req.headers.origin)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.authId = token;
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        if (!closed && !sockets.clients.size) {
          lastUsed = Date.now();
          jobs.revoke();
          chats.setAuto(null, false);
          shared = [];
        }
      });
      ws.on('message', () => ws.close(1008));
      ws.send(JSON.stringify({ type: 'connected', value: { projectId: project.id } }));
    });
  });

  function state(session) {
    const snapshot = store.get('snapshot');
    const info = project.workbenchId ? workbenchManifest(project.root) : null;
    const matched = !project.workbenchId || info?.id === project.workbenchId;
    if (info && matched) project.name = info.name;
    const entry = matched ? entryStatus(project) : null;
    // Extracting metadata from large captured frames is expensive. New records,
    // edits and screenshot updates all append an event, read receipts invalidate above.
    const seq = store.latest();
    if (recentReviews?.seq !== seq) recentReviews = { seq, ...listReviews(store, { limit: 200 }) };
    return {
      project: {
        id: project.id,
        workbenchId: matched ? project.workbenchId : null,
        gitManagement: !!info && matched && project.canEdit,
        versionCount: matched ? info?.versions.length : undefined,
        name: project.name,
        root: project.root,
        demo: project.demo,
        entry: project.entry,
        entryStatus: entry,
        inbox: project.inbox,
        output: project.output,
        canEdit: matched && project.canEdit,
        canBuild: !!project.build,
        build: project.build,
      },
      grant: jobs.activeGrant,
      browserLauncher: options.browser === true,
      sharedKnowledge: knowledge().length,
      version: release.version,
      exporters: { full: release.full.hash, lite: release.lite.hash },
      snapshot: summarize(snapshot, 0, 200),
      dirty: store.get('dirty', false),
      warnings,
      events: recentReviews.events,
      reviewHasMore: recentReviews.hasMore,
      reviewWorkflow: true,
      jobs: store.jobs(32).map(brief),
      chat: chats.state(chats.current(session)),
    };
  }

  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; form-action 'none'");
    check(!closed, '服务已停止', 'OFFLINE', 503);
    check(req.headers.host === authority, '访问地址无效', 'HOST', 403);
    const path = req.url;
    const audience = req.headers.origin;
    const file = inline && audience === 'null';
    function cors() {
      res.setHeader('Access-Control-Allow-Origin', audience);
      res.setHeader('Vary', 'Origin');
    }
    // A file: document and sandboxed frames can both have an opaque origin.
    // Expose only a constant availability marker, never a pairing key or project.
    if (!parent && !options.desktop && path === '/launcher/status' && req.method === 'GET') {
      check(!audience || audience === 'null' || audience === origin,
        '请从本机工作台检测服务', 'ORIGIN', 403);
      res.setHeader('Vary', 'Origin');
      if (req.headers.origin === 'null') res.setHeader('Access-Control-Allow-Origin', 'null');
      return send(res, { service: 'playable-workbench', protocol: 1, inline });
    }
    if ((isApp(audience) || (file && req.method === 'OPTIONS')) && path.startsWith('/api/')) {
      cors();
      if (req.method === 'OPTIONS') {
        check(req.headers['access-control-request-method'] === 'POST', '方法不支持', 'METHOD', 405);
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'POST');
        if (req.headers['access-control-request-private-network'] === 'true')
          res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.writeHead(204);
        res.end();
        return;
      }
    }
    if (!parent && req.method === 'GET' && (path === '/' || path === '/lite')) {
      const edition = path === '/' ? 'full' : 'lite';
      return bytes(res, release[edition].bytes, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    check(req.method === 'POST', '方法不支持', 'METHOD', 405);
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!parent && !options.desktop && path === '/launcher/stop') {
      // Only the local launcher knows uiAdmin. Never accept a page session,
      // even when the user has already paired this browser with a project.
      check(audience === undefined, '此入口只供本机启动器使用', 'ORIGIN', 403);
      check(sameToken(bearer, uiAdmin), '启动器凭据无效', 'AUTH', 401);
      fields(await read(req, 512), []);
      check(!hasWork(), '协同对话或候选任务仍在运行，请等任务结束后重试。', 'BUSY', 409);
      res.setHeader('Connection', 'close');
      res.once('finish', () => close().catch((error) => console.error('关闭协同服务失败', error.message)));
      return send(res, { ok: true });
    }
    if (path === '/mcp' || (!parent && path === '/launcher/pair')) {
      check(req.headers.origin === undefined, '此入口只供本机客户端使用', 'ORIGIN', 403);
      if (path === '/launcher/pair') {
        check(sameToken(bearer, uiAdmin), '启动器凭据无效', 'AUTH', 401);
        const data = await read(req, 512);
        if ('challenge' in data) {
          fields(data, ['challenge']);
          authorize(data.challenge);
          return send(res, { ok: true });
        }
        return send(res, { link: link(data.edition) });
      }
      const owner = chats.owner(bearer);
      check(owner || sameToken(bearer, cliToken), '未授权的 MCP 请求', 'AUTH', 401);
      return serveMcp(owner ? { ...service, chat: owner } : service, req, res, await read(req, limit.meta), !!owner);
    }
    check(isUI(audience), '请求来源不受信任', 'ORIGIN', 403);
    if (path === '/api/pair') {
      const data = await read(req, 512);
      const launcher = 'verifier' in data;
      if (launcher) {
        check(file && !parent, '请在原工作台页面连接。', 'ORIGIN', 403);
        cors();
        fields(data, ['verifier']);
        const proof = digest(data.verifier) && sha(data.verifier);
        check(challenges.get(proof)?.expiry > Date.now(), '连接尚未授权或已过期。', 'PAIR', 401);
        challenges.delete(proof);
      } else {
        fields(data, ['key']);
        const ticket = pairing.get(data.key);
        check(!ticket || ticket.audience === audience, '配对来源不匹配。', 'ORIGIN', 403);
        if (file) cors();
        check(ticket?.expiry > Date.now(), '配对链接已使用或过期。请重新打开协同入口。', 'PAIR', 401);
        pairing.delete(data.key);
      }
      const token = secret();
      sessions.set(token, { audience, launcher, expiry: Date.now() + 12 * 60 * 60000,
        tabId: chats.last.tabId, files: new Map() });
      if (launcher) return send(res, { token, launcher: true });
      if (file) return send(res, { token, projectId: project.id });
      const resumeProject = resume;
      resume = null;
      return send(res, { token, projectId: project.id, resumeProject });
    }
    check(
      (!file || bearer) && (!sessions.has(bearer) || sessions.get(bearer).audience === audience),
      '请求来源不受信任', 'ORIGIN', 403,
    );
    if (file) cors();
    check(session(bearer, audience), '请从本机启动器重新配对', 'AUTH', 401);
    const client = sessions.get(bearer);
    lastUsed = Date.now();
    // A URL action grants no access to the configured project or history.
    // Only a successful directory proof can issue a project session.
    if (file) {
      const launcherOnly = path === '/api/project/bind' || path === '/api/launcher/ping';
      check(sessions.get(bearer).launcher === launcherOnly, '需要匹配的工程授权。', 'FORBIDDEN', 403);
      if (path === '/api/launcher/ping') {
        fields(await read(req, 512), []);
        return send(res, { ok: true });
      }
    }
    if (path === '/api/project/bind') return send(res, await bind(await read(req, 4096), audience, bearer));
    if (['/api/project/git', '/api/project/git-preview', '/api/project/git-save', '/api/project/git-changes'].includes(path)) {
      const data = await read(req, path.endsWith('-save') ? limits.manifest : 512);
      check(!closed && [...sockets.clients].some((ws) => ws.authId === bearer && ws.readyState === 1),
        '请先连接当前工程的协同服务。', 'OFFLINE', 409);
      const manifest = workbenchManifest(project.root);
      check(project.canEdit && project.workbenchId && project.workbenchId === data.id && manifest?.id === data.id,
        '工程目录与当前工程不一致，请重新打开工程。', 'CONFLICT', 409);
      check(!manifest.gitDisabled, '当前工程已暂停 Git 联动。', 'GIT_DISABLED', 409);
      if (path.endsWith('-save')) return send(res, await saveGitVersion(project, data));
      if (path.endsWith('-changes')) {
        fields(data, ['id']);
        return send(res, await gitChanges(project));
      }
      if (path.endsWith('-preview')) {
        fields(data, ['id', 'hash']);
        return bytes(res, await gitPreview(project, data.hash, { preferWorkingTree: true }), 'application/octet-stream');
      }
      fields(data, ['id', 'head']);
      return send(res, { ...await gitHistory(project, data.head), entry: project.entry });
    }
    if (path === '/api/project/open-folder') {
      const data = await read(req, 512);
      fields(data, ['id']);
      check(
        project.workbenchId && project.workbenchId === data.id && workbenchInfo(project.root)?.id === data.id,
        '工程目录与当前工程不一致，请重新打开工程。', 'CONFLICT', 409,
      );
      await (options.openFolder || openFolder)(project.root);
      return send(res, { ok: true });
    }
    if (path === '/api/project/thumbnail') {
      const data = await read(req, 512);
      fields(data, ['id', 'hash']);
      check(project.workbenchId && project.workbenchId === data.id, '工程未关联或已变化', 'CONFLICT', 409);
      check(digest(data.hash), '版本原件摘要无效');
      const cancel = new AbortController();
      res.once('close', () => cancel.abort());
      const pool = await coverPool();
      if (closed || res.destroyed) return;
      const preview = await pool.requestVersion(store, data.hash, cancel.signal);
      if (closed || res.destroyed) return;
      res.setHeader('X-Project-Cache', preview.hit ? 'hit' : 'miss');
      return bytes(res, preview.bytes, preview.mime);
    }
    if (path.startsWith('/api/references/')) {
      const checkProject = () => check(
        !closed && (!project.workbenchId || workbenchInfo(project.root)?.id === project.workbenchId),
        '工程已变化，请重新打开当前工程。', 'CONFLICT', 409,
      );
      if (path.startsWith('/api/references/upload?')) {
        const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
        const content = await read(req, limit.html, true);
        checkProject();
        return send(res, uploadReference(store, params.get('name'), content, params.get('destination')));
      }
      const data = await read(req, 1024);
      fields(data, ['/api/references/remove', '/api/references/file', '/api/references/thumbnail'].includes(path) ? ['id'] : []);
      checkProject();
      switch (path) {
        case '/api/references/list':
          return send(res, listReferences(store));
        case '/api/references/thumbnail': {
          const cancel = new AbortController();
          res.once('close', () => cancel.abort());
          const pool = await coverPool();
          if (closed || res.destroyed) return;
          const preview = await pool.request(store, data.id, cancel.signal);
          checkProject();
          res.setHeader('X-Reference-Cache', preview.hit ? 'hit' : 'miss');
          return bytes(res, preview.bytes, preview.mime);
        }
        case '/api/references/file': {
          const file = await readReference(store, data.id);
          checkProject();
          return bytes(res, file.bytes, 'application/octet-stream', file.name);
        }
        case '/api/references/pick': {
          const parentPath = await (options.pickReferenceDirectory || pickDirectory)(
            '选择「' + project.name + '」的参考作品存放位置，将创建本工程专属子目录。', true,
          );
          checkProject();
          return send(res, parentPath ? setReferenceDirectory(store, parentPath) : listReferences(store));
        }
        case '/api/references/reset':
          return send(res, setReferenceDirectory(store, null));
        case '/api/references/open':
          await (options.openFolder || openFolder)(getReferenceDirectory(store));
          return send(res, { ok: true });
        case '/api/references/remove': {
          const result = removeReference(store, data.id);
          const { discardReferenceCover } = await import('./reference-covers.js');
          discardReferenceCover(store, data.id);
          return send(res, result);
        }
        default:
          return send(res, { message: '未知参考作品操作' }, 404);
      }
    }
    if (path.startsWith('/api/chat/upload/')) {
      const [kind, query] = path.slice('/api/chat/upload/'.length).split('?');
      const tabId = new URLSearchParams(query).get('tabId') ?? client.tabId;
      const chat = chats.get(tabId);
      const threadId = chat.threadId;
      const content = await read(req, limit.html, true);
      check(chat === chats.get(tabId) && threadId === chat.threadId, '会话已变化，请重新添加附件', 'STALE_THREAD', 409);
      const file = upload(store, kind, content);
      // Knowing a digest from the history of another thread does not grant
      // permission to attach it. The current UI uploads each file before send.
      const previous = client.files.get(tabId);
      const ids = previous?.threadId === threadId ? previous.ids : new Set();
      ids.delete(file.id);
      ids.add(file.id);
      if (ids.size > 6) ids.delete(ids.values().next().value);
      client.files.set(tabId, { threadId, ids });
      return send(res, file);
    }
    if (path.startsWith('/api/blob/')) {
      const hash = path.slice('/api/blob/'.length);
      check(digest(hash), '无效的包摘要');
      const content = await read(req, limit.html, true);
      check(
        /<[a-z][\s\S]*>/i.test(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)),
        '无效的 UTF-8 HTML',
      );
      store.putBlob(hash, content);
      return send(res, { hash });
    }
    // Up to six marked reviews, one manual still and six file image previews.
    const size = path === '/api/chat/send' ? 13 * 1600000 + limit.meta
      : path === '/api/report' ? limit.report : 8 * limit.meta;
    const data = await read(req, size);
    const reply = (payload) => send(res, payload || { ok: true });
    const chat = path.startsWith('/api/chat/') || path === '/api/preview'
      ? chats.get(data.tabId ?? client.tabId) : null;
    switch (path) {
      case '/api/state':
        return reply(state(client));
      case '/api/preview': {
        const item = chat.threadId && store.previewMessage(chat.threadId, data.id);
        check(item, '请重新选择当前对话中的版本', 'NOT_FOUND', 404);
        return bytes(res, store.preview(item.hash), 'application/octet-stream', item.name);
      }
      case '/api/entry': {
        const file = readEntry(project);
        check(file, '请先指定或构建工程入口文件', 'NOT_FOUND', 404);
        return bytes(res, Buffer.from(file.html), 'application/octet-stream', file.name);
      }
      case '/api/missing': {
        check(
          Array.isArray(data.hashes) && data.hashes.length <= limit.packages * 2 && data.hashes.every(digest),
          '文件摘要列表无效',
        );
        return reply({ hashes: data.hashes.filter((h) => !store.hasBlob(h)) });
      }
      case '/api/snapshot': {
        const before = store.get('snapshot');
        check(
          (before?.id || null) === data.previous,
          '另一个页面已更新快照，请刷新后再同步',
          'CONFLICT',
          409,
        );
        const current = saveSnapshot(store, data, release);
        if (current.id !== before?.id) {
          jobs.invalidate();
          notify('snapshot', { id: current.id });
        }
        return reply(summarize(current, 0, 200));
      }
      case '/api/dirty':
      case '/api/clear': {
        const previous = store.get('snapshot');
        check((previous?.id || null) === data.previous, '快照已由其他页面更新', 'CONFLICT', 409);
        if (path === '/api/clear') store.saveSnapshot(null, []);
        else store.set('dirty', true);
        jobs.invalidate();
        notify('snapshot', { dirty: true });
        return reply();
      }
      case '/api/report': {
        const { events, ...receipt } = submitReview(store, data);
        reviews(events, client);
        return reply({ added: events.length, events: events.slice(-10), ...receipt });
      }
      case '/api/library': {
        check(Array.isArray(data.items) && data.items.length <= 50, '一次最多共享 50 条选型摘要');
        shared = data.items.map((item) => {
          check(
            item?.state === 'current' && item.id && item.title && Array.isArray(item.tags),
            '仅允许当前可用选型',
          );
          return {
            id: clip(item.id, 160),
            title: clip(item.title, 180),
            kind: clip(item.kind, 32),
            summary: clip(item.summary, 800),
            tags: item.tags.slice(0, 16).map((t) => clip(t, 60)),
            library: clip(item.library, 160),
            state: 'current',
          };
        });
        expires = Date.now() + 1800000;
        notify('library', shared.length);
        return reply({ shared: shared.length });
      }
      case '/api/events':
        return reply(await dispatchTool(service, 'wb_events_list', data));
      case '/api/reviews':
        return reply(listReviews(store, data));
      case '/api/review':
        return reply(editorReview(store, data.id));
      case '/api/review-edit': {
        const result = editReview(store, data);
        jobs.invalidate();
        notify('events', result.events);
        return reply({ added: result.events.length, ...result });
      }
      case '/api/review-image':
        return reply(reviewScreenshot(store, data.id));
      case '/api/chat/file': {
        const file = download(store, chat.threadId, data.id);
        return bytes(res, file.bytes, 'application/octet-stream', file.name);
      }
      case '/api/chat/thumbnail': {
        const preview = thumbnail(store, chat.threadId, data.id);
        return bytes(res, preview.bytes, preview.mime);
      }
      case '/api/plan':
        return reply(jobs.request(data));
      case '/api/build':
        return reply(jobs.request(data, 'build'));
      case '/api/job':
        return reply(jobs.details(data.jobId));
      case '/api/revoke':
        jobs.revoke();
        return reply();
      case '/api/confirm':
        return reply(brief(jobs.confirm(data)));
      case '/api/cancel':
        return reply(brief(jobs.cancel(data.jobId)));
      case '/api/artifact': {
        const { file, bytes: content } = jobs.artifact(data.jobId, data.fileId);
        return bytes(res, content, 'application/octet-stream', file.name);
      }
      case '/api/chat/connect':
        await chat.connect();
        return reply(chat.state());
      case '/api/chat/models':
        await chat.refreshModels();
        return reply(chat.state());
      case '/api/chat/model':
        chat.chooseModel(data.model);
        return reply(chat.state());
      case '/api/chat/effort':
        chat.chooseEffort(data);
        return reply(chat.state());
      case '/api/chat/select':
        return reply(chats.select(client, data));
      case '/api/chat/focus':
        return reply(chats.focus(client, chat));
      case '/api/chat/close':
        await chats.remove(chat, sessions.values());
        return reply(chats.state(chats.current(client)));
      case '/api/chat/send': {
        const files = client.files.get(chat.tabId);
        if (Array.isArray(data.files) && data.files.length)
          check(
            files?.threadId === chat.threadId && data.files.every((f) => files.ids.has(f?.id)),
            '请在当前会话中重新添加附件',
            'STALE_ATTACHMENT',
            409,
          );
        const result = await chat.send(data);
        if (files === client.files.get(chat.tabId)) client.files.delete(chat.tabId);
        return reply(result);
      }
      case '/api/chat/stop':
        check(!data.turnId || data.turnId === chat.turnId, '当前轮次已变化', 'STALE_TURN', 409);
        await chat.stop();
        return reply();
      case '/api/chat/auto':
        chats.setAuto(chat, data.enabled);
        return reply(chat.state());
      case '/api/chat/permission':
        chat.permissions.resolve(data.key, data.allow, data.answers);
        return reply();
      default:
        check(false, '未知请求', 'NOT_FOUND', 404);
    }
  }
  async function close() {
    if (closed) return;
    closed = true;
    discovery?.close();
    if (typeof cleanup !== 'undefined') clearInterval(cleanup);
    watchStop?.();
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    const ended = new Promise((done) => server.close(done));
    server.closeAllConnections();
    const closing = [...children.values()].map(async (slot) => slot.closing || (await slot.start).close());
    await Promise.allSettled([jobs?.close(), chats?.close(), covers?.then((pool) => pool.close()), ended, ...closing]);
    children.clear();
    store?.close();
    if (existsSync(lock)) {
      try {
        if (locateService(project).uiAdmin === uiAdmin) unlinkSync(lock);
      } catch {}
    }
  }
  return service;
}
