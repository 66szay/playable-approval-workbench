import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import codecs from 'playwright-core/lib/utilsBundle';
import { sha } from '../../companion/common.js';
import { locateService, startService } from '../../companion/service.js';
import { readManifest } from '../../src/approval/review.js';
import { addVersion, project } from '../../src/projects/model.js';

const starter = readFileSync('src/projects/blank.html');
const hash = sha(starter);
const edited = '<html><body>First playable</body></html>';
function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wb-scope-')));
  const parent = join(home, 'projects');
  let service;
  t.after(async () => {
    await service?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 4 });
  });
  function create(folderName) {
    const root = join(parent, folderName);
    const doc = project({ name: '当前工程 · ' + folderName });
    addVersion(doc, { title: '初始版本', kind: 'starter' }, [
      { name: 'index.html', paths: ['index.html'], sha256: hash, size: starter.length },
    ]);
    mkdirSync(join(root, '.workbench'), { recursive: true });
    writeFileSync(join(root, '.workbench/project.json'), JSON.stringify(doc));
    writeFileSync(join(root, 'index.html'), starter);
    writeFileSync(join(root, 'build.json'), JSON.stringify({ entry: 'index.html' }));
    const proof = () => {
      const nonce = randomUUID();
      writeFileSync(join(root, '.workbench', 'bind-' + nonce + '.request'), '');
      return { id: doc.id, nonce, folderName, pick: false };
    };
    return { root, doc, proof };
  }
  const post = (origin, token, path, data, from = service.origin) =>
    fetch(origin + '/api/' + path, {
      method: 'POST',
      headers: { Origin: from, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: Buffer.isBuffer(data) ? data : JSON.stringify(data ?? {}),
    });
  async function pair({ origin, key }) {
    const res = await post(origin, '', 'pair', { key });
    assert.equal(res.status, 200);
    const { token } = await res.json();
    const request = (path, data, from) => post(origin, token, path, data, from);
    const api = async (path, data) => {
      const result = await request(path, data);
      const body = await result.json();
      assert.equal(result.status, 200, body.message);
      return body;
    };
    return { api, request, token, origin };
  }
  async function launch(options = {}) {
    service = await startService({
      port: 0,
      cli: { version: 'fixture' },
      dataDir: join(home, 'data'),
      projectParents: [parent],
      ...options,
    });
    return { service, ...(await pair(service.pair())) };
  }
  return { launch, create, pair, post };
}

test('Git requires a live socket for the same paired project and honors the project switch', async (t) => {
  const { launch, create, pair } = fixture(t);
  const folder = create('工程 Git'), id = folder.doc.id;
  const main = await launch({ browser: true });
  const client = await pair(await main.api('project/bind', folder.proof()));
  const idle = await pair(await main.api('project/bind', folder.proof()));
  const error = async (session, action = 'git', projectId = id) => {
    const response = await session.request('project/' + action, { id: projectId });
    assert.equal(response.status, 409);
    return (await response.json()).error;
  };
  assert.equal(await error(client), 'OFFLINE');
  const ws = new WebSocket(client.origin.replace('http:', 'ws:') + '/events',
    ['wb-v2', client.token], { origin: main.origin });
  t.after(() => ws.terminate());
  await once(ws, 'message');
  assert.equal((await client.api('project/git', { id })).repository, false);
  assert.equal(await error(client, 'git', 'different-project'), 'CONFLICT');
  for (const path of ['git', 'git-changes', 'git-preview', 'git-save']) assert.equal(await error(idle, path), 'OFFLINE');
  writeFileSync(join(folder.root, '.workbench/project.json'), JSON.stringify({ ...folder.doc, gitDisabled: true }));
  for (const path of ['git', 'git-changes', 'git-preview', 'git-save']) assert.equal(await error(client, path), 'GIT_DISABLED');
  ws.close();
  await once(ws, 'close');
  assert.equal(await error(client), 'OFFLINE');
  assert(!existsSync(join(folder.root, '.git')));
});

test('browser binding isolates the demo, identical blank HTML, approvals, and the actual write directory', async (t) => {
  const { launch, create, pair } = fixture(t);
  const a = create('开发甲'),
    b = create('开发乙');
  const main = await launch({
    browser: true,
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start') {
          assert.equal(cwd, a.root);
          assert.equal(params.cwd, a.root);
          assert.equal(params.sandbox, 'workspace-write');
          assert.match(params.developerInstructions, /index\.html/);
          return {
            cwd,
            sandbox: { type: 'workspaceWrite' },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            thread: { id: 'first' },
            model: 'fixture',
          };
        }
        assert.equal(method, 'turn/start');
        writeFileSync(join(cwd, 'index.html'), edited);
        const turn = { id: 'first-turn', status: 'completed' };
        onEvent('turn/completed', { threadId: params.threadId, turn });
        return { turn };
      },
    }),
  });
  const note = {
    format: 'workbench-note',
    version: 1,
    hash,
    sessionId: 'one',
    row: { kind: 'annotation', id: 'note', text: '只在积分练习' },
  };
  await main.api('report', note);
  const bind = (folder) => main.api('project/bind', folder.proof());
  const [first, second] = await Promise.all([bind(a), bind(a)]);
  assert.equal(first.origin, second.origin);
  assert.notEqual(first.key, second.key);
  assert.notEqual(first.origin, main.origin);
  const client = await pair(first);
  const state = await client.api('state');
  assert.equal(state.browserLauncher, true);
  assert.equal(state.project.demo, false);
  assert.equal(state.project.workbenchId, a.doc.id);
  assert.equal(state.project.name, a.doc.name);
  assert.equal(state.project.root, a.root);
  assert.equal(state.project.inbox, join(a.root, 'inbox'));
  assert.equal(state.project.canBuild, false);
  assert.equal(state.project.entryStatus.hash, hash);
  assert.deepEqual(state.events, []);
  await client.api('blob/' + hash, starter);
  await client.api('snapshot', {
    previous: null,
    baseIndex: 0,
    edition: 'full',
    exporterSha256: state.exporters.full,
    entries: [{ name: 'index.html', hash, working: hash }],
  });
  note.row.text = '只在开发甲';
  await client.api('report', note);
  await client.api('chat/select', { mode: 'workspace-write', confirmWrite: true });
  await client.api('chat/send', { message: '制作第一个试玩' });
  assert.equal(await (await client.request('entry')).text(), edited);
  const other = await pair(await bind(b));
  const next = await other.api('state');
  assert.equal(next.project.workbenchId, b.doc.id);
  assert.notEqual(next.project.id, state.project.id);
  assert.notEqual(next.project.output, state.project.output);
  assert.equal(next.project.entryStatus.hash, hash);
  assert.deepEqual(next.events, []);
  assert.deepEqual(next.chat.threads, []);
  assert.equal(next.snapshot, null);
  const again = await (await pair(await bind(a))).api('state');
  assert.equal(again.events[0].title, '只在开发甲');
  assert.equal(again.chat.messages.at(-1).hash, sha(edited));
  assert.equal(again.chat.messages.at(-1).summary, '制作第一个试玩');
  assert.equal((await main.api('state')).events[0].title, '只在积分练习');
  await main.service.close();
  for (const dir of [state.project.output, next.project.output])
    assert.equal(existsSync(join(dir, '..', 'runtime.json')), false);
});

test('chat sends numbered review screenshots and files, preserving original evidence and image order', async (t) => {
  function png(red, marked = false, height = 64) {
    const frame = new codecs.PNG({ width: 64, height });
    for (let i = 0; i < frame.data.length; i += 4) {
      const x = (i / 4) % 64, y = Math.floor(i / 256);
      frame.data[i] = red;
      frame.data[i + 1] = marked && x < 18 && y < 18 ? 160 : 0;
      frame.data[i + 3] = 255;
    }
    return 'data:image/png;base64,' + codecs.PNG.sync.write(frame).toString('base64');
  }
  const { launch, create, pair } = fixture(t);
  const folder = create('批注');
  const inputs = [];
  const { api, request, service } = await launch({
    project: folder.root,
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start') {
          assert.match(params.developerInstructions, /files\[\]\.path/);
          assert.match(params.developerInstructions, /时间码/);
          return {
            cwd,
            sandbox: { type: 'workspaceWrite' },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
            thread: { id: 'review-thread' },
            model: 'fixture',
          };
        }
        assert.equal(method, 'turn/start');
        inputs.push(params.input);
        writeFileSync(join(cwd, 'index.html'), edited);
        const threadId = params.threadId;
        const turn = { id: 'review-turn', status: 'completed' };
        const item = { id: 'summary', type: 'agentMessage', text: '**放大底部按钮**\n验证通过' };
        onEvent('item/completed', { threadId, turnId: turn.id, item });
        onEvent('turn/completed', { threadId, turn });
        return { turn };
      },
    }),
  });
  const note = { format: 'workbench-note', version: 1, hash, sessionId: 's' };
  const general = await api('report', {
    ...note,
    row: {
      id: 'general', kind: 'annotation', text: '底部留白稍多',
      drawing: { strokes: [] }, screenshot: { dataUrl: png(220) },
    },
  });
  assert.equal(general.reviewCard.scope, 'general');
  assert.equal(general.reviewCard.marked, true);
  const row = {
    kind: 'annotation',
    id: 'object',
    text: '下载按钮放大一点',
    viewport: { width: 360, height: 640 },
    target: { name: 'cta_btn_bg', path: '/hud/cta_btn_bg', bounds: { x: 12, y: 40, w: 32, h: 64 } },
    recordedFrame: 40,
    frame: 100,
    elapsedMs: 980,
  };
  const first = await api('report', { ...note, row });
  assert.equal(first.reviewId, first.events[0].id);
  assert.equal(first.reviewCard.hasImage, false);
  row.screenshot = { dataUrl: png(32), canvasRect: { x: 12, y: 40, w: 256, h: 256 } };
  const updated = await api('report', { ...note, row });
  assert.equal(updated.reviewId, first.reviewId);
  assert.equal(updated.events[0].kind, 'review.updated');
  assert.equal(updated.reviewCard.scope, 'object');
  assert.deepEqual(updated.reviewCard.targets, [{
    name: 'cta_btn_bg', path: '/hud/cta_btn_bg', box: { x: 0, y: 0, w: 0.125, h: 0.25 },
  }]);
  assert.equal(updated.reviewCard.hasImage, true);
  const retry = await api('report', { ...note, row });
  assert.equal(retry.added, 0);
  assert.deepEqual(retry.reviewCard, updated.reviewCard);
  const original = await api('review-image', { id: retry.reviewId });
  assert.equal(original.image, row.screenshot.dataUrl);
  assert.deepEqual(original.targets, updated.reviewCard.targets);
  assert.equal(original.sourceHash, sha(original.image));
  const detail = await api('review', { id: retry.reviewId });
  assert.deepEqual(detail.content.screenshot.canvasRect, row.screenshot.canvasRect);
  assert(!JSON.stringify(detail).includes('base64'));
  assert.deepEqual(inputs, []);
  await api('chat/select', { mode: 'workspace-write', confirmWrite: true });
  const marked = { id: updated.reviewId, sourceHash: original.sourceHash, image: png(32, true), boxed: [2] };
  const html = Buffer.from('<!doctype html><html><button>下载</button></html>');
  const picture = png(80);
  const material = await api('chat/upload/html', html);
  const upload = await api('chat/upload/image', Buffer.from(picture.split(',')[1], 'base64'));
  const video = await api('chat/upload/video', Buffer.from('\x00\x00\x00\x14ftypisom\x00\x00\x00\x00'));
  assert.equal((await request('chat/file', { id: material.id })).status, 404);
  const send = {
    message: '根据批注调整',
    reviewIds: [general.reviewId, updated.reviewId],
    reviewImages: [marked],
    image: png(64),
    files: [
      { id: material.id, name: '试玩.html', kind: 'html' },
      { id: upload.id, name: '示意.png', kind: 'image', preview: picture },
      { id: video.id, name: '片段.mp4', kind: 'video', preview: png(97) },
    ],
    context: { reviewVersions: { [general.reviewId]: 'v2', [updated.reviewId]: 'v2' } },
  };
  const tooMany = await request('chat/send', { ...send, reviewIds: Array(7).fill(first.reviewId) });
  assert.equal(tooMany.status, 400);
  for (const reviewImages of [
    [marked, marked],
    [{ ...marked, id: 'evt_unknown' }],
    [{ ...marked, id: general.reviewId }],
    [{ ...marked, sourceHash: sha(png(220)) }],
    [{ ...marked, image: png(220) }],
    [{ ...marked, boxed: [1] }],
    [{ ...marked, boxed: [2, 2] }],
    [{ ...marked, image: png(32, true, 16) }],
    [{ ...marked, image: 'data:image/jpeg;base64,AA==' }],
  ]) assert.equal((await request('chat/send', { ...send, reviewImages })).status, 400);
  const other = await pair(service.pair());
  assert.equal((await other.request('chat/send', send)).status, 409);
  assert.deepEqual(inputs, []);
  await api('chat/send', send);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].length, 6);
  assert.deepEqual(inputs[0].slice(1).map((item) => item.url), [png(220), marked.image, send.image, picture, png(97)]);
  const refs = JSON.parse(inputs[0][0].text.split('\n').at(-1));
  assert.deepEqual(refs.reviews.map((r) => [r.numbers, r.imageIndex, r.boxed]), [
    [[1], 1, []],
    [[2], 2, [2]],
  ]);
  assert.equal(refs.manualImageIndex, 3);
  assert.deepEqual(refs.files.map((file) => file.imageIndex), [undefined, 4, 5]);
  assert.deepEqual(readFileSync(refs.files[0].path), html);
  assert.equal(inputs[0][0].type, 'text');
  assert.match(inputs[0][0].text, /cta_btn_bg/);
  assert.match(inputs[0][0].text, /底部留白稍多/);
  assert.match(inputs[0][0].text, /reviewVersions/);
  assert(!inputs[0][0].text.includes('base64'));
  assert(!inputs[0][0].text.includes('<html>'));
  assert(!inputs[0][0].text.includes('ftypisom'));
  assert.equal((await request('chat/thumbnail', { id: material.id })).status, 404);
  for (const [id, image] of [[upload.id, picture], [video.id, png(97)]]) {
    const thumb = await request('chat/thumbnail', { id });
    assert.equal(thumb.headers.get('Content-Type'), 'image/png');
    assert.deepEqual(Buffer.from(await thumb.arrayBuffer()), Buffer.from(image.split(',')[1], 'base64'));
  }
  await api('chat/select', { mode: 'read-only' });
  assert.equal((await request('chat/file', { id: upload.id })).status, 404);
  assert.equal((await request('chat/thumbnail', { id: upload.id })).status, 404);
  assert.equal((await request('chat/send', send)).status, 409);
  await api('chat/select', { threadId: 'review-thread', confirmWrite: true });
  const { chat } = await api('state');
  const user = chat.messages.find((m) => m.type === 'user');
  assert.deepEqual(user.reviewIds, send.reviewIds);
  assert.deepEqual(user.refs, ['底部留白稍多', row.text]);
  assert.deepEqual(user.reviewCards, [
    { ...general.reviewCard, version: 'v2', numbers: [1], imageIndex: 1, boxed: [] },
    { ...updated.reviewCard, version: 'v2', numbers: [2], imageIndex: 2, boxed: [2] },
  ]);
  assert.equal(user.imageCount, 5);
  assert.deepEqual(user.files, refs.files);
  assert.deepEqual(await api('review-image', { id: first.reviewId }), original);
  const download = await request('chat/file', { id: material.id });
  assert.equal(download.headers.get('Content-Type'), 'application/octet-stream');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), html);
  assert(!JSON.stringify(user).includes('base64'));
  assert.equal(chat.messages.at(-1).summary, '放大底部按钮');
});

test('only authenticated launcher pages may bind; child API and websocket require their exact parent origin', async (t) => {
  const { launch, create, pair, post } = fixture(t);
  const a = create('main'),
    b = create('other');
  const main = await launch({ project: a.root });
  assert.equal((await main.api('project/bind', a.proof())).origin, main.origin);
  assert.equal((await post(main.origin, '', 'project/bind', b.proof())).status, 401);
  const noProof = await main.request('project/bind', { ...b.proof(), nonce: randomUUID() });
  assert.equal(noProof.status, 409);
  assert.equal((await noProof.json()).error, 'PICK_REQUIRED');
  const packet = await main.api('project/bind', b.proof());
  const { origin, key } = packet;
  assert.equal((await post(origin, '', 'pair', { key }, origin)).status, 403);
  const client = await pair(packet);
  assert.equal((await post(origin, '', 'pair', { key })).status, 401);
  assert.equal((await post(origin, main.token, 'state')).status, 401);
  assert.equal((await client.request('project/bind', a.proof())).status, 403);
  assert.equal((await client.request('state', {}, 'null')).status, 403);
  const allowed = await client.request('state');
  assert.equal(allowed.headers.get('access-control-allow-origin'), main.origin);
  const ws = (from) =>
    new WebSocket(origin.replace('http:', 'ws:') + '/events', ['wb-v2', client.token], { origin: from });
  await assert.rejects(once(ws(origin), 'open'), /403/);
  const socket = ws(main.origin);
  const [message] = await once(socket, 'message');
  assert.equal(JSON.parse(message).value.projectId, (await allowed.json()).project.id);
  socket.close();
});

test('shutdown requires a local admin and respects a busy child even with an idle root', async (t) => {
  const { launch, create, pair } = fixture(t);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const main = await launch({
    browser: true,
    processFactory: () => ({
      async initialize() { started.resolve(); await finish.promise; },
      async request() { return {}; },
      async close() {},
    }),
  });
  const { uiAdmin, cliToken } = locateService(main.service.project);
  const stop = (token, from, origin = main.origin, data = {}) => fetch(origin + '/launcher/stop', {
    method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...(from && { Origin: from }) },
  });
  for (const origin of ['null', main.origin, 'https://example.org'])
    assert.equal((await stop(uiAdmin, origin)).status, 403);
  for (const token of [main.token, cliToken, '']) assert.equal((await stop(token)).status, 401);
  assert.equal((await stop(uiAdmin, null, main.origin, { force: true })).status, 400);
  const child = await pair(await main.api('project/bind', create('协同子项目').proof()));
  assert.equal((await stop(uiAdmin, null, child.origin)).status, 403);
  const connecting = child.request('chat/connect');
  try {
    await started.promise;
    const denied = await stop(uiAdmin);
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).error, 'BUSY');
  } finally {
    finish.resolve();
    await connecting;
  }
  assert.equal(main.service.hasWork(), false);
  assert.equal((await child.request('state')).status, 200);
});

test('a local HTML verifier is single use, launcher only, and renewed solely by the native launcher', async (t) => {
  const { launch, post } = fixture(t);
  const verifier = sha(randomUUID());
  const challenge = sha(verifier);
  const { service, origin, token: http } = await launch({ browser: true, challenge });
  const { uiAdmin } = locateService(service.project);
  const exchange = (body) => post(origin, '', 'pair', body, 'null');
  const register = (body, token = uiAdmin, from) =>
    fetch(origin + '/launcher/pair', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...(from && { Origin: from }),
      },
      body: JSON.stringify(body),
    });
  const preflight = await fetch(origin + '/api/pair', {
    method: 'OPTIONS',
    headers: {
      Origin: 'null',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, Authorization',
      'Access-Control-Request-Private-Network': 'true',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'null');
  assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');
  assert.equal(preflight.headers.has('access-control-allow-credentials'), false);
  assert.equal((await register({ challenge }, http)).status, 401);
  assert.equal((await register({ challenge }, uiAdmin, 'null')).status, 403);
  assert.equal((await register({ challenge: 'invalid' })).status, 400);
  assert.equal((await register({ challenge, edition: 'full' })).status, 400);
  assert.equal((await post(origin, '', 'pair', { verifier })).status, 403);
  assert.equal((await exchange({ key: challenge })).status, 401);
  assert.equal((await exchange({ verifier: challenge })).status, 401);
  assert.equal((await exchange({ verifier, key: 'extra' })).status, 400);
  const responses = await Promise.all([exchange({ verifier }), exchange({ verifier })]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401]);
  const accepted = responses.find((r) => r.ok);
  assert.equal(accepted.headers.get('access-control-allow-origin'), 'null');
  const session = await accepted.json();
  assert.deepEqual(session, { token: session.token, launcher: true });
  assert.deepEqual(await (await post(origin, session.token, 'launcher/ping', {}, 'null')).json(), { ok: true });
  assert.equal((await post(origin, session.token, 'state', {}, 'null')).status, 403);
  assert.equal((await post(origin, session.token, 'launcher/ping')).status, 403);
  assert.equal((await post(origin, http, 'state', {}, 'null')).status, 403);
  const next = sha(randomUUID());
  const confirmed = await register({ challenge: sha(next) });
  assert.deepEqual(await confirmed.json(), { ok: true });
  assert.equal((await exchange({ verifier: next })).status, 200);
  const expired = sha(randomUUID());
  assert.equal((await register({ challenge: sha(expired) })).status, 200);
  const future = Date.now() + 121000;
  const clock = t.mock.method(Date, 'now', () => future);
  try {
    assert.equal((await exchange({ verifier: expired })).status, 401);
  } finally {
    clock.mock.restore();
  }
});

test('inline pairing needs the directory proof for configured and child roots and scopes API and WebSocket sessions', async (t) => {
  const { launch, create, post } = fixture(t);
  const first = create('原目录 & 项目'), second = create('另一个工程');
  const verifier = sha(randomUUID());
  const { origin, api, token: http } = await launch({
    browser: true, challenge: sha(verifier), project: first.root,
    pickProject: () => assert.fail('Original HTML must never call the directory picker'),
  });
  const { token } = await (await post(origin, '', 'pair', { verifier }, 'null')).json();
  const socket = (url, credential, from) =>
    new WebSocket(url.replace('http:', 'ws:') + '/events', ['wb-v2', credential], { origin: from });
  const request = (path, data) => post(origin, token, path, data, 'null');
  for (const action of ['state', 'chat/connect', 'entry', 'project/open-folder', 'references/list', 'references/pick'])
    assert.equal((await request(action, { id: first.doc.id })).status, 403);
  await assert.rejects(once(socket(origin, token, 'null'), 'open'), /403/);
  assert.equal((await request('project/bind', { ...first.proof(), pick: true })).status, 400);
  for (const folder of [first, second]) {
    const response = await request('project/bind', folder.proof());
    assert.equal(response.status, 200);
    const packet = await response.json();
    const key = { key: packet.key };
    assert.equal((await post(packet.origin, '', 'pair', key)).status, 403);
    const paired = await post(packet.origin, '', 'pair', key, 'null');
    assert.equal(paired.status, 200);
    assert.equal((await post(packet.origin, '', 'pair', key, 'null')).status, 401);
    const { token: member } = await paired.json();
    const state = await post(packet.origin, member, 'state', {}, 'null');
    assert.equal(state.headers.get('access-control-allow-origin'), 'null');
    assert.equal((await state.json()).project.root, folder.root);
    assert.equal((await post(packet.origin, member, 'state')).status, 403);
    assert.equal((await post(packet.origin, member, 'project/bind', first.proof(), 'null')).status, 403);
    await assert.rejects(once(socket(packet.origin, member, origin), 'open'), /403/);
    const ws = socket(packet.origin, member, 'null');
    assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'connected');
    ws.close();
    assert.equal((await post(origin, http, 'state')).status, 200);
    const legacy = await api('project/bind', folder.proof());
    assert.equal((await post(legacy.origin, '', 'pair', { key: legacy.key }, 'null')).status, 403);
    assert.equal((await post(legacy.origin, '', 'pair', { key: legacy.key })).status, 200);
  }
});

test('opening a folder uses only the paired project root and rechecks the manifest on each click', async (t) => {
  const { launch, create, pair, post } = fixture(t);
  const a = create('工程 甲 & 乙'),
    b = create('第二个工程');
  const opened = [];
  const main = await launch({ openFolder: (root) => opened.push(root) });
  const action = 'project/open-folder';
  const id = a.doc.id;
  assert.equal((await main.request(action, { id })).status, 409);
  const client = await pair(await main.api('project/bind', a.proof()));
  assert.equal((await post(client.origin, '', action, { id })).status, 401);
  assert.equal((await client.request(action, { id }, 'null')).status, 403);
  assert.equal((await client.request(action, { id, path: b.root })).status, 400);
  assert.equal((await client.request(action, { id: b.doc.id })).status, 409);
  assert.deepEqual(opened, []);
  assert.deepEqual(await client.api(action, { id }), { ok: true });

  // Copied folders can have an identical id. The paired origin determines which one to open.
  b.doc.id = id;
  writeFileSync(join(b.root, '.workbench/project.json'), JSON.stringify(b.doc));
  const copy = await pair(await main.api('project/bind', b.proof()));
  assert.deepEqual(await copy.api(action, { id }), { ok: true });
  assert.equal((await post(copy.origin, client.token, action, { id })).status, 401);
  create('工程 甲 & 乙');
  assert.equal((await client.request(action, { id })).status, 409);
  assert.deepEqual(opened, [a.root, b.root]);
});

test('version covers require a bound, intact, full package from the current manifest', async (t) => {
  const { launch, create, pair, post } = fixture(t);
  const { root, doc, proof } = create('版本封面');
  const folder = join(root, '.workbench', 'objects');
  mkdirSync(folder);
  const file = (content, name = 'index.html') => {
    const bytes = Buffer.from(content);
    const sha256 = sha(bytes);
    writeFileSync(join(folder, sha256), bytes);
    return { name, sha256, size: bytes.length };
  };
  const shortcut = file('<meta name="playable-stage-link" content="1"><body>shortcut</body>');
  const stage = file('shortcut', 'level.stage.html');
  const original = file(edited);
  const draft = file('<body>draft</body>');
  const linked = file('linked');
  linkSync(join(folder, linked.sha256), join(root, 'other.html'));
  const v = addVersion(doc, { title: '打包' }, [original, shortcut, stage, linked]);
  doc.drafts.push({ ...draft, packageId: v.packages[0].id, at: v.at });
  writeFileSync(join(root, '.workbench/project.json'), JSON.stringify(doc));

  const main = await launch();
  const client = await pair(await main.api('project/bind', proof()));
  const action = 'project/thumbnail';
  const id = doc.id;
  const input = { id, hash: original.sha256 };
  const get = (hash) => client.request(action, { id, hash });
  assert.equal((await main.request(action, input)).status, 409);
  assert.equal((await post(client.origin, '', action, input)).status, 401);
  assert.equal((await client.request(action, { ...input, id: 'other' })).status, 409);
  assert.equal((await client.request(action, { ...input, path: root })).status, 400);
  assert.equal((await get('../index.html')).status, 400);
  for (const denied of [hash, draft.sha256, stage.sha256, shortcut.sha256, sha('outside')])
    assert.equal((await get(denied)).status, 404);
  assert.equal((await get(linked.sha256)).status, 409);
  writeFileSync(join(folder, original.sha256), Buffer.alloc(original.size));
  assert.equal((await get(original.sha256)).status, 409);
  writeFileSync(join(folder, original.sha256), 'bad size');
  assert.equal((await get(original.sha256)).status, 409);
  create('版本封面');
  assert.equal((await get(hash)).status, 409);
});

test('reference uploads respect the paired project, selected destination and current manifest', async (t) => {
  const { launch, create, pair } = fixture(t);
  const a = create('工程 A'), b = create('工程 B');
  const opened = [];
  let chosen = a.root;
  const main = await launch({
    pickReferenceDirectory: async () => chosen,
    openFolder: (path) => opened.push(path),
  });
  const client = await pair(await main.api('project/bind', a.proof()));
  const other = await pair(await main.api('project/bind', b.proof()));
  const initial = await client.api('references/list');
  const upload = (dest, name = '参考 #1 & 2.html') =>
    'references/upload?' + new URLSearchParams({ name, destination: dest });
  for (const path of ['references/pick', 'references/open', 'references/reset'])
    assert.equal((await client.request(path, { directory: b.root })).status, 400);
  assert.deepEqual(opened, []);
  const custom = await client.api('references/pick');
  assert.equal(custom.directory, join(a.root, '试玩参考-' + (await client.api('state')).project.id));
  chosen = null;
  assert.deepEqual(await client.api('references/pick'), custom);
  await client.api('references/open');
  assert.deepEqual(opened, [custom.directory]);
  assert.equal((await client.request(upload(initial.destination), starter)).status, 409);
  assert.equal((await client.request(upload(custom.destination, '../index.html'), starter)).status, 400);
  const { item } = await client.api(upload(custom.destination), starter);
  assert.equal(item.path, join(custom.directory, '参考 #1 & 2.html'));
  assert.deepEqual(readFileSync(item.path), starter);
  const preview = await client.request('references/file', { id: item.id });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'application/octet-stream');
  assert.match(preview.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), starter);
  assert.equal((await client.request('references/file', { path: item.path })).status, 400);
  assert.equal((await client.request('references/file', { id: item.path })).status, 404);
  assert.equal((await other.request('references/file', { id: item.id })).status, 404);
  assert.equal((await other.request('references/thumbnail', { id: item.id })).status, 404);
  assert.equal((await client.request('references/thumbnail', { path: item.path })).status, 400);
  assert.deepEqual((await other.api('references/list')).items, []);
  assert.equal((await other.request('references/remove', { id: item.id })).status, 404);
  assert.equal((await other.request('chat/send', { message: '参考', referenceIds: [item.id] })).status, 404);
  assert.equal((await other.request(upload(custom.destination), starter)).status, 409);
  const restored = await client.api('references/reset');
  assert.equal(restored.directory, initial.directory);
  assert.deepEqual(restored.items, [item]);
  writeFileSync(item.path, 'changed');
  assert.equal((await client.request('references/file', { id: item.id })).status, 409);
  assert.equal((await client.request('references/thumbnail', { id: item.id })).status, 409);
  create('工程 A');
  assert.equal((await client.request('references/file', { id: item.id })).status, 409);
  assert.equal((await client.request('references/list')).status, 409);
  assert.equal((await client.request(upload(restored.destination), starter)).status, 409);
});

test('a failed project startup releases its slot and never executes a build from its own manifest', async (t) => {
  const { launch, create, pair } = fixture(t);
  const folder = create('开局');
  const main = await launch();
  const profile = join(folder.root, 'build.json');
  writeFileSync(profile, JSON.stringify({ entry: 'index.html', build: { executable: 'node', args: [] } }));
  const bad = await main.request('project/bind', folder.proof());
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).message, /执行命令/);
  writeFileSync(profile, JSON.stringify({ entry: 'index.html' }));
  const client = await pair(await main.api('project/bind', folder.proof()));
  assert.equal((await client.api('state')).project.workbenchId, folder.doc.id);
});

test('reusing a physical folder for a new project keeps the former history separate and recoverable', async (t) => {
  const { launch, create, pair } = fixture(t);
  const main = await launch();
  const bind = async (dir) => pair(await main.api('project/bind', dir.proof()));
  const first = create('同名工程');
  const client = await bind(first);
  await client.api('report', {
    format: 'workbench-note',
    version: 1,
    hash,
    sessionId: 'one',
    row: { kind: 'annotation', id: 'note', text: '原工程' },
  });
  const previous = await client.api('state');
  const replacement = await (await bind(create('同名工程'))).api('state');
  assert.notEqual(previous.project.id, replacement.project.id);
  assert.deepEqual(replacement.events, []);
  writeFileSync(join(first.root, '.workbench/project.json'), JSON.stringify(first.doc));
  const restored = await (await bind(first)).api('state');
  assert.equal(restored.project.id, previous.project.id);
  assert.equal(restored.events[0].title, '原工程');
});

test('project reconnect keeps the selected mode and the original in-flight turn', async (t) => {
  const { launch, create, pair } = fixture(t);
  const folder = create('权限隔离');
  let finish;
  const main = await launch({
    processFactory: ({ cwd, onEvent }) => ({
      async initialize() {},
      async close() {},
      async request(method) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start')
          return {
            cwd,
            sandbox: { type: 'dangerFullAccess' },
            approvalPolicy: 'never',
            approvalsReviewer: 'user',
            thread: { id: 'first' },
            model: 'fixture',
          };
        assert.equal(method, 'turn/start');
        const turn = { id: 'ongoing', status: 'inProgress' };
        finish = () =>
          onEvent('turn/completed', { threadId: 'first', turn: { ...turn, status: 'completed' } });
        return { turn };
      },
    }),
  });
  const connect = async () => {
    const client = await pair(await main.api('project/bind', folder.proof()));
    const url = client.origin.replace('http:', 'ws:') + '/events';
    const socket = new WebSocket(url, ['wb-v2', client.token], { origin: main.origin });
    await once(socket, 'message');
    return {
      ...client,
      close: async () => {
        socket.close();
        await once(socket, 'close');
      },
    };
  };
  const one = await connect(),
    two = await connect();
  const mode = 'danger-full-access';
  const { tabId } = (await one.api('state')).chat;
  await two.close();
  assert.equal((await one.api('state')).chat.mode, mode);
  await one.api('chat/send', { message: '测试已确认的任务' });
  await one.close();
  const back = await connect();
  const resumed = (await back.api('state')).chat;
  assert.equal(resumed.tabId, tabId);
  assert.equal(resumed.mode, mode);
  assert.equal(resumed.turnId, 'ongoing');
  assert.equal(resumed.busy, true);
  finish();
  const { chat } = await back.api('state');
  assert.equal(chat.mode, mode);
  assert.equal(chat.threadId, 'first');
  assert.equal(chat.busy, false);
  assert.equal(chat.threads[0].id, 'first');
  await back.api('chat/select', { mode: 'workspace-write', confirmWrite: true });
  await back.close();
  const again = await connect();
  assert.equal((await again.api('state')).chat.mode, 'workspace-write');
  assert.equal((await again.api('chat/focus', { tabId })).mode, mode);
  await again.close();
});

test('a writable conversation keeps new rejections out of a background automatic analysis', async (t) => {
  const { launch, create, pair } = fixture(t);
  const { api, request, service } = await launch({ project: create('权限隔离').root });
  const demo = readFileSync('examples/approval-demo.html');
  const digest = sha(demo);
  await api('blob/' + digest, demo);
  await api('snapshot', {
    previous: null, baseIndex: 0, edition: 'full', exporterSha256: (await api('state')).exporters.full,
    entries: [{ name: 'index.html', hash: digest, working: digest }],
  });
  const feedback = {
    format: 'playable-workbench-approval', version: 1, decision: 'changes-requested',
    time: '2026-12-16T10:00:00Z', html_sha256: digest, manifest: readManifest(demo.toString()),
    runtime_nodes: [], runtime_paths: [], reviewer: '审核员', param_note: '积分', scene_note: '按钮',
  };
  const readonly = await api('chat/select', { mode: 'read-only' });
  await api('chat/auto', { enabled: true });
  const other = await pair(service.pair());
  const write = await api('chat/select');
  assert.equal(write.mode, 'danger-full-access');
  // A second window is still focused on the read-only subscriber.
  assert.equal((await other.api('state')).chat.tabId, readonly.tabId);
  const stale = await request('chat/send', {
    tabId: readonly.tabId, expectedMode: write.mode, message: '调整按钮',
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, 'STALE_MODE');
  await api('report', feedback);
  const background = (await other.api('state')).chat;
  assert.equal(background.auto, true);
  assert.equal(background.pendingAnalysis, 0);
  await other.api('report', { ...feedback, scene_note: '第二条' });
  assert.equal((await other.api('state')).chat.pendingAnalysis, 1);
  await other.api('chat/auto', { enabled: false });
});

test('parallel access, uploads and MCP previews stay with the originating tab even in different windows', async (t) => {
  const { launch, create, pair } = fixture(t);
  const folder = create('并行交付');
  const processes = [];
  const main = await launch({
    project: folder.root,
    processFactory: ({ cwd, connection, onEvent }) => {
      const threadId = 'worker-' + processes.length;
      processes.push({
        connection,
        finish: () => onEvent('turn/completed', { threadId, turn: { id: 'turn', status: 'completed' } }),
      });
      return {
        async initialize() {},
        async close() {},
        async request(method, params) {
          if (method === 'account/read') return { requiresOpenaiAuth: false };
          if (method === 'thread/start') {
            assert.equal(params.sandbox, 'danger-full-access');
            assert.equal(params.approvalPolicy, 'never');
            return {
              cwd, thread: { id: threadId }, sandbox: { type: 'dangerFullAccess' },
              approvalPolicy: 'never', approvalsReviewer: 'user',
            };
          }
          assert.equal(method, 'turn/start');
          return { turn: { id: 'turn', status: 'inProgress' } };
        },
      };
    },
  });
  const other = await pair(main.service.pair());
  const first = (await main.api('state')).chat.tabId;
  const second = (await main.api('chat/select')).tabId;
  assert.equal((await other.api('state')).chat.tabId, first);
  assert.notEqual(first, second);
  const file = Buffer.from('<html>reference</html>');
  const upload = await main.api('chat/upload/html?tabId=' + first, file);
  const files = [{ id: upload.id, size: file.length, kind: 'html', name: 'ref.html' }];
  const data = { message: '附件测试', files };
  assert.equal((await main.request('chat/send', { ...data, tabId: second })).status, 409);
  assert.equal((await other.request('chat/send', { ...data, tabId: first })).status, 409);
  await main.api('chat/send', { ...data, tabId: first });
  assert.equal(main.service.idleSince(), null);
  await main.api('chat/send', { message: '另一个任务', tabId: second });
  assert.equal((await main.request('chat/close', { tabId: first })).status, 409);
  assert.equal((await main.request('chat/stop', { tabId: second, turnId: 'stale' })).status, 409);
  const read = await main.api('chat/select', { mode: 'read-only' });
  assert.equal(read.tabs.filter((tab) => tab.busy).length, 2);
  const { connection } = processes[0];
  const client = new Client({ name: 'parallel-delivery', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(connection.endpoint), {
      requestInit: { headers: { Authorization: 'Bearer ' + connection.token } },
    }));
    writeFileSync(join(folder.root, 'index.html'), edited);
    const result = await client.callTool({
      name: 'wb_preview_attach', arguments: { path: 'index.html', expectedSha256: sha(edited) },
    });
    assert.equal(result.structuredContent.state, 'pending');
  } finally {
    await client.close();
  }
  writeFileSync(join(folder.root, 'index.html'), '<html>another build</html>');
  processes[1].finish();
  processes[0].finish();
  assert.equal((await main.api('state')).chat.tabId, read.tabId);
  const preview = (await other.api('state')).chat.messages.at(-1);
  assert.equal(preview.hash, sha(edited));
  assert.equal((await main.request('preview', { id: preview.id, tabId: first })).status, 200);
  assert.equal((await main.request('preview', { id: preview.id, tabId: second })).status, 404);
  const restored = await main.api('chat/select', { threadId: 'worker-0' });
  assert.equal(restored.tabs.length, 3);
  assert.equal(restored.tabId, first);
  await main.api('chat/close', { tabId: first });
  assert.equal((await main.request('chat/send', { message: '过期', tabId: first })).status, 409);
  const revoked = await fetch(connection.endpoint, {
    method: 'POST', headers: { Authorization: 'Bearer ' + connection.token },
  });
  assert.equal(revoked.status, 401);
});
