import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createProject, loadRelease, entryStatus, readEntry } from './project.js';
import { Store } from './store.js';
import { Chat } from './chat.js';
import { Jobs, brief } from './jobs.js';
import { receiveReview, reviewDetail, watchInbox } from './reviews.js';
import { saveSnapshot, summarize } from './snapshots.js';
import { serveMcp, dispatchTool } from './mcp.js';
import { codexBinary } from './codex-process.js';
import { check, clip, digest, limit, secret, sameToken, object } from './common.js';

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

export async function startService(options = {}) {
  const project = createProject(options);
  const release = loadRelease();
  const cli = options.cli || codexBinary(options.codex, options.runningCodex);
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 1024,
    perMessageDeflate: false,
    handleProtocols: () => 'wb-v2',
  });
  const sessions = new Map(),
    pairing = new Map();
  const uiAdmin = secret(),
    cliToken = secret(),
    appToken = secret();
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
  const appOrigin = 'https://workbench.playable.invalid';
  const isApp = (value) => options.desktop === true && value === appOrigin;
  const isUI = (value) => value === origin || isApp(value);
  let store,
    jobs,
    chat,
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
  const service = { project, release, origin, server, link, close, knowledge };
  function link(edition = 'full') {
    const key = secret();
    pairing.set(key, Date.now() + 15 * 60000);
    return origin + (edition === 'lite' ? '/lite' : '/') + '#pair=' + key;
  }
  function notify(type, value) {
    if (closed) return;
    const message = JSON.stringify({ type, value });
    for (const ws of sockets.clients) {
      if (ws.readyState !== 1) continue;
      if (ws.bufferedAmount > 4 * limit.meta) ws.terminate();
      else ws.send(message);
    }
  }
  function reviews(events) {
    if (!events.length) return;
    jobs.invalidate();
    notify('events', events.slice(-15));
    chat.enqueue(events);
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
      JSON.stringify({ origin, projectId: project.id, pid: process.pid, cliToken, uiAdmin }),
      { flag: 'wx', mode: 0o600 },
    );
    store = new Store(project);
    jobs = new Jobs(store, release, notify, options.verifier);
    chat = new Chat({
      store,
      cli,
      notify,
      connection: { endpoint: authUrl, token: appToken },
      processFactory: options.processFactory,
    });
    Object.assign(service, { store, jobs, chat });
    watchStop = watchInbox(store, reviews, warn);
  } catch (e) {
    await close();
    throw e;
  }

  function session(token) {
    if (!token || !sessions.has(token) || sessions.get(token) < Date.now()) return false;
    sessions.set(token, Date.now() + 12 * 60 * 60000);
    return true;
  }
  cleanup = setInterval(() => {
    for (const map of [sessions, pairing])
      for (const [token, expiry] of map) if (expiry < Date.now()) map.delete(token);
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
      !session(token)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.authId = token;
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        if (!closed && !sockets.clients.size) {
          jobs.revoke();
          chat.setAuto(false);
          shared = [];
        }
      });
      ws.on('message', () => ws.close(1008));
      ws.send(JSON.stringify({ type: 'connected', value: { projectId: project.id } }));
    });
  });

  function state() {
    const snapshot = store.get('snapshot');
    const entry = entryStatus(project);
    return {
      project: {
        id: project.id,
        name: project.name,
        root: project.root,
        demo: project.demo,
        entry: project.entry,
        entryStatus: entry,
        inbox: project.inbox,
        output: project.output,
        canEdit: project.canEdit,
        canBuild: !!project.build,
        build: project.build,
      },
      grant: jobs.activeGrant,
      sharedKnowledge: knowledge().length,
      version: release.version,
      exporters: { full: release.full.hash, lite: release.lite.hash },
      snapshot: summarize(snapshot, 0, 200),
      dirty: store.get('dirty', false),
      warnings,
      events: store.list({ newest: true, limit: 40 }).events,
      jobs: store.jobs(32).map(brief),
      chat: chat.state(),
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
    if (isApp(req.headers.origin) && path.startsWith('/api/')) {
      res.setHeader('Access-Control-Allow-Origin', appOrigin);
      res.setHeader('Vary', 'Origin');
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
    if (req.method === 'GET' && (path === '/' || path === '/lite')) {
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
    if (path === '/mcp' || path === '/launcher/pair') {
      check(req.headers.origin === undefined, '此入口只供本机客户端使用', 'ORIGIN', 403);
      if (path === '/launcher/pair') {
        check(sameToken(bearer, uiAdmin), '启动器凭据无效', 'AUTH', 401);
        const { edition } = await read(req, 512);
        return send(res, { link: link(edition) });
      }
      check(sameToken(bearer, cliToken) || sameToken(bearer, appToken), '未授权的 MCP 请求', 'AUTH', 401);
      return serveMcp(service, req, res, await read(req, limit.meta), sameToken(bearer, appToken));
    }
    check(isUI(req.headers.origin), '请求来源不受信任', 'ORIGIN', 403);
    if (path === '/api/pair') {
      const { key } = await read(req, 512);
      check(
        pairing.has(key) && pairing.get(key) > Date.now(),
        '配对链接已使用或过期。请重新打开协同入口。',
        'PAIR',
        401,
      );
      pairing.delete(key);
      const token = secret();
      sessions.set(token, Date.now() + 12 * 60 * 60000);
      return send(res, { token, projectId: project.id });
    }
    check(session(bearer), '请从本机启动器重新配对', 'AUTH', 401);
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
    const data = await read(req, path === '/api/report' ? limit.report : 8 * limit.meta);
    const reply = (payload) => send(res, payload || { ok: true });
    switch (path) {
      case '/api/state':
        return reply(state());
      case '/api/preview': {
        const item = chat.threadId && store.messages(chat.threadId).find(
          (m) => m.type === 'preview' && m.id === data.id);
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
        const events = receiveReview(store, data);
        reviews(events);
        return reply({ added: events.length, events: events.slice(-10) });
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
      case '/api/review':
        return reply(reviewDetail(store, data.id));
      case '/api/review-image': {
        const { payload } = store.review(data.id);
        const image = payload.preview_reference?.image || payload.row?.screenshot?.dataUrl;
        check(
          typeof image === 'string' &&
            image.length <= 1600000 &&
            /^data:image\/(jpeg|png|webp);base64,[\w+/]+=*$/.test(image),
          '没有可用截图',
        );
        return reply({ image });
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
        chat.select(data);
        return reply(chat.state());
      case '/api/chat/send':
        return reply(await chat.send(data));
      case '/api/chat/stop':
        await chat.stop();
        return reply();
      case '/api/chat/auto':
        chat.setAuto(data.enabled);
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
    if (typeof cleanup !== 'undefined') clearInterval(cleanup);
    watchStop?.();
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    const ended = new Promise((done) => server.close(done));
    server.closeAllConnections();
    await Promise.allSettled([jobs?.close(), chat?.close(), ended]);
    store?.close();
    if (existsSync(lock)) {
      try {
        if (locateService(project).uiAdmin === uiAdmin) unlinkSync(lock);
      } catch {}
    }
  }
  return service;
}
