import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { sha, projectFile } from '../../companion/common.js';
import { createProject } from '../../companion/project.js';
import { Store } from '../../companion/store.js';
import { Chat } from '../../companion/chat.js';
import { Jobs } from '../../companion/jobs.js';
import { runBuild } from '../../companion/runner.js';
import { dispatchTool } from '../../companion/mcp.js';
import { startService, locateService } from '../../companion/service.js';
import { saveSnapshot, planBatch } from '../../companion/snapshots.js';
import { receiveReview, reviewDetail, submitReview } from '../../companion/reviews.js';
import { readManifest } from '../../src/approval/review.js';
import { withAutoplayPreview } from '../../src/source/autoplay.js';
import { numberReviews, reviewBoxes, reviewCard } from '../../src/collaboration/review-card.js';

const demo = readFileSync('examples/approval-demo.html', 'utf8');
const still = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const hash = sha(demo);
const release = { full: { hash: sha('build-1') } };
const key = 'reward.points',
  changes = { [key]: 7 };
const report = {
  format: 'playable-workbench-approval',
  version: 1,
  decision: 'changes-requested',
  reviewer: '单测',
  scene_note: '检查按钮',
  param_note: '改为 7',
  time: '2026-12-16T10:00:00Z',
  html_sha256: hash,
  manifest: readManifest(demo),
  runtime_nodes: [],
  runtime_paths: [],
};
const approve = {
  ...report,
  decision: 'approved',
  runtime_nodes: report.manifest.nodes.map((n) => n.id),
  runtime_paths: report.manifest.parameters.map((p) => p.path).sort(),
};
function scratch(t, close) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-unit-'));
  t.after(async () => {
    await close?.();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return dir;
}
function snapshot(store, b = demo + '<!-- B -->') {
  const entries = [demo, b].map((html, index) => {
    const digest = sha(html);
    store.putBlob(digest, Buffer.from(html));
    return { name: index ? 'b.html' : 'a.html', hash: digest, working: digest };
  });
  return saveSnapshot(
    store,
    { edition: 'full', entries, baseIndex: 0, exporterSha256: release.full.hash },
    release,
  );
}
const fake = async () => ({
  async check(input) {
    return { html: input.html + '<!-- test -->', verified: 'test', evidence: [] };
  },
  async close() {},
});
function setup(t, verifier = fake) {
  const dir = scratch(t, async () => {
    await jobs.close();
    store.close();
  });
  const project = createProject({ dataDir: dir });
  const store = new Store(project);
  const jobs = new Jobs(store, release, () => {}, verifier);
  const data = snapshot(store);
  const req = { snapshotId: data.id, overrides: changes };
  return { store, jobs, project, data, req };
}
const submit = (jobs, j, k) => jobs.submit({ planId: j.id, planDigest: j.planDigest, idempotencyKey: k });
const confirm = (jobs, j, bounds) => jobs.confirm({ jobId: j.id, planDigest: j.planDigest, bounds });
async function settled(store, job) {
  for (let i = 0; i < 250; i++) {
    const state = store.job(job.id);
    if (!['queued', 'running'].includes(state.state)) return state;
    await delay(10);
  }
  throw Error('任务未终止');
}

test('snapshots preserve exact bytes, monotonic revision identity and all-or-nothing preflight', (t) => {
  const { store, req, data, project } = setup(t);
  assert.equal(store.blob(hash), demo);
  assert.equal(snapshot(store).id, data.id);
  assert.equal(planBatch(store, req).outputs.length, 2);
  const plan = planBatch(store, {
    ...req,
    variants: [{ name: 'A' }, { name: 'B', overrides: { [key]: 12 } }],
  });
  assert.deepEqual(
    plan.outputs.map((o) => o.diff[0].after),
    [7, 7, 12, 12],
  );
  assert.throws(() => planBatch(store, { ...req, variants: [{ name: 'EASY' }, { name: 'easy' }] }), /重复/);
  for (const name of ['../unsafe', 'CON', 'with:colon', 'A/evil'])
    assert.throws(() => planBatch(store, { ...req, name }));
  for (const overrides of [
    { [key]: 1000 },
    { [key]: 4.5 },
    { [key]: '7' },
    { 'feedback.duration': 0.123 },
    { 'x.__proto__': 0 },
    JSON.parse('{"__proto__":1}'),
  ]) {
    assert.throws(() => planBatch(store, { ...req, overrides }));
  }
  const changed = snapshot(store, demo.replace('"max":100,', '"max":3,'));
  assert.throws(() => planBatch(store, req), /快照/);
  assert.throws(() => planBatch(store, { ...req, snapshotId: changed.id }), /b.html/);
  assert.notEqual(snapshot(store).id, data.id);
  assert.throws(() => store.putBlob(hash, Buffer.from('x')), /摘要/);
  assert.throws(() => projectFile(project.root, '../secret'), /超出/);
});

test('approval provenance, imported duplicates, note amendments, stale claims and cursor recovery', async (t) => {
  const service = setup(t);
  const { store } = service;
  const [first] = receiveReview(store, report);
  assert.equal(first.kind, 'review.changes');
  assert.equal(receiveReview(store, report, 'inbox').length, 0);
  assert.equal(reviewDetail(store, first.id).bound, true);
  assert.throws(() => reviewDetail(store, first.id, sha('other')), /不一致/);
  assert.throws(() => receiveReview(store, { ...report, decision: 'approved' }), /运行时/);
  assert.throws(
    () => receiveReview(store, { ...approve, manifest: { ...approve.manifest, version: 9 } }),
    /清单/,
  );
  receiveReview(store, approve, 'inbox');
  assert.equal(store.decision(hash), 'changes-requested');
  receiveReview(store, { ...approve, time: '2026-12-16T11:00:00Z' });
  assert.equal(store.decision(hash), 'conflict');
  const note = {
    version: 1,
    format: 'workbench-note',
    sessionId: 's',
    hash,
    row: { kind: 'annotation', id: 'A', text: '退回' },
  };
  const [event] = receiveReview(store, note);
  note.row.supersededBy = 17;
  note.row.screenshot = { dataUrl: still };
  receiveReview(store, note);
  assert.equal(reviewDetail(store, event.id).content.supersededBy, 17);
  assert(!JSON.stringify(reviewDetail(store, event.id)).includes('base64'));
  const updates = await dispatchTool(service, 'wb_events_list', { afterSeq: event.seq });
  assert.equal(updates.events.length, 1);
  assert.equal(updates.events[0].kind, 'review.updated');
  await assert.rejects(dispatchTool(service, 'wb_context_get', { projectId: 'other' }), /跨工程/);
  await assert.rejects(dispatchTool(service, 'wb_batch_plan', { ...service.req, approve: true }), /未知/);
  await assert.rejects(dispatchTool(service, 'wb_approve', {}), /未知/);
});

test('single approval receipts refer back to inbox evidence without replaying events', (t) => {
  const { store } = setup(t);
  const approval = {
    ...report,
    preview_reference: {
      recorded_frame: 31,
      runtime_frame: 66,
      elapsed_ms: 450,
      image: still,
    },
  };
  const [received] = receiveReview(store, approval, 'inbox');
  const { events, reviewId, reviewCard } = submitReview(store, approval);
  assert.equal(reviewId, received.id);
  assert.deepEqual(events, []);
  assert.equal(store.review(reviewId).source, 'inbox');
  assert.equal(reviewCard.scope, 'general');
  assert.equal(reviewCard.text, '检查按钮\n改为 7');
  assert.equal(reviewCard.recordedFrame, 31);
  assert.equal(reviewCard.frame, 66);
  assert.equal(reviewCard.elapsedMs, 450);
  assert.equal(reviewCard.hasImage, true);
  assert(!JSON.stringify(reviewCard).includes('base64'));
  const suggestion = {
    format: 'playable-workbench-history-proposals',
    version: 1,
    time: report.time,
    html_sha256: hash,
    history_proposals: [{ status: 'pending', targets: [{ name: 'CTA' }], note: '再往上移一点' }],
  };
  const proposal = submitReview(store, suggestion);
  assert.equal(proposal.reviewId, proposal.events[0].id);
  assert.equal(proposal.reviewCard.scope, 'object');
  assert.equal(proposal.reviewCard.text, '再往上移一点');
  assert.equal(submitReview(store, suggestion).reviewId, proposal.reviewId);
  const bundle = submitReview(store, {
    schemaVersion: 1,
    activeSessionId: 's',
    sessions: [{ id: 's', source: { sha256: hash }, records: [{ kind: 'annotation', id: 'batch' }] }],
  });
  assert.equal(bundle.events.length, 1);
  assert.equal(bundle.reviewId, undefined);
});

test('object numbers span reviews and boxes use the actual capture surface and matching replay frame', () => {
  const names = ['play', 'reset', 'hidden'];
  const viewport = { width: 200, height: 400 };
  const canvasRect = { x: 20, y: 40, w: 100, h: 200 };
  const targets = [
    { name: names[0], bounds: { x: 45, y: 90, w: 50, h: 100 } },
    { name: names[1], bounds: { x: 95, y: 10, w: 75, h: 80 } },
    { name: names[2], bounds: { x: -30, y: 80, w: 10, h: 10 } },
  ];
  const content = { viewport, targets, screenshot: { canvasRect, scope: 'canvas' } };
  assert.deepEqual(reviewBoxes(content).map((target) => target.box), [
    { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
    { x: 0.75, y: 0, w: 0.25, h: 0.25 },
    null,
  ]);
  const ink = reviewBoxes({ ...content, screenshot: { canvasRect, scope: 'canvas-with-viewport-ink' } });
  assert.deepEqual(ink[0].box, { x: 0.225, y: 0.225, w: 0.25, h: 0.25 });
  assert.deepEqual(reviewBoxes({ viewport, targets }), ink);
  assert.equal(reviewBoxes({ targets })[0].box, null);
  const proposal = reviewCard({
    kind: 'review.proposals',
    content: {
      preview_reference: { recorded_frame: 9 },
      history_proposals: [9, 10, null].map((recordedFrame) => ({
        recordedFrame, viewport, targets: [targets[0]],
      })),
    },
  });
  assert.deepEqual(proposal.targets.map((target) => target.box), [ink[0].box, null, null]);
  const cards = [reviewCard({ content }), reviewCard({ content: {} }), proposal];
  assert.deepEqual(numberReviews(cards).map((card) => card.numbers), [[1, 2, 3], [4], [5, 6, 7]]);
  assert(!cards.some((card) => card.numbers));
});

test('automatic review analysis sends the captured still once and refuses a text-only model', async (t) => {
  const { store } = setup(t);
  const [approval] = receiveReview(store, { ...report, preview_reference: { image: still } });
  const [note] = receiveReview(store, {
    format: 'workbench-note', version: 1, hash, sessionId: 'one',
    row: { id: 'no-image', kind: 'annotation', text: '无截图' },
  });
  const inputs = [];
  const chat = new Chat({
    store, notify() {}, connection: { token: 'test-token' }, cli: { version: 'test' },
    processFactory: ({ cwd }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start')
          return {
            cwd, thread: { id: 'auto' }, sandbox: { type: 'readOnly' },
            approvalPolicy: 'on-request', approvalsReviewer: 'user',
          };
        assert.equal(method, 'turn/start');
        inputs.push(params.input);
        return { turn: { id: 'auto-1' } };
      },
    }),
  });
  try {
    const request = { message: '分析批注', reviewIds: [note.id, approval.id] };
    await assert.rejects(chat.send({
      ...request, reviewImages: [{ id: note.id, image: still, sourceHash: sha(still), boxed: [1] }],
    }), /没有原截图/);
    await chat.connect();
    chat.models = [{ id: 'text', acceptsImages: false }, { id: 'photo', acceptsImages: true }];
    chat.model = 'text';
    await assert.rejects(chat.send(request), /不支持图片/);
    assert.equal(chat.state().messages.filter((m) => m.type === 'user').length, 0);
    chat.model = 'photo';
    chat.setAuto(true);
    await chat.send(request, true);
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].length, 2);
    assert.deepEqual(inputs[0][1], { type: 'image', url: still });
    const { reviews } = JSON.parse(inputs[0][0].text.split('\n').at(-1));
    assert.deepEqual(reviews.map((r) => [r.numbers, r.imageIndex]), [[[1], undefined], [[2], 1]]);
    const message = chat.state().messages.at(-1);
    assert.equal(message.automatic, true);
    assert.equal(message.imageCount, 1);
    assert(!JSON.stringify(message).includes('base64'));
    assert.deepEqual(store.review(approval.id).payload.preview_reference, { image: still });
    chat.event('turn/completed', { threadId: 'auto', turn: { id: 'auto-1', status: 'completed' } });
  } finally {
    await chat.close();
  }
});

test('a rejected send leaves no phantom citation and an accepted one consumes matching auto analysis', async (t) => {
  const { store } = setup(t);
  let reject = true;
  const inputs = [];
  const chat = new Chat({
    store,
    notify() {},
    connection: { token: 'fixture-token' },
    cli: { version: 'fixture' },
    processFactory: ({ cwd }) => ({
      async initialize() {},
      async close() {},
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start')
          return {
            thread: { id: 'fixture' },
            cwd,
            sandbox: { type: 'readOnly' },
            approvalPolicy: 'on-request',
            approvalsReviewer: 'user',
          };
        assert.equal(method, 'turn/start');
        if (reject) throw Error('发送失败');
        inputs.push(params.input);
        return { turn: { id: 'accepted' } };
      },
    }),
  });
  const [event] = receiveReview(store, report);
  const drawings = ['a', 'b'].map((id) => {
    const row = {
      id,
      kind: 'annotation',
      text: '调整画笔标注的区域 ' + id,
      recordedFrame: 55,
      target: { name: 'button-' + id, path: '/hud/' + id, image: 'data:image/png;base64,AQID' },
      drawing: { strokes: [{ points: Array(3000).fill([0.12566, 0.47891]) }] },
    };
    const [r] = receiveReview(store, { format: 'workbench-note', version: 1, hash, sessionId: 's', row });
    assert(!JSON.stringify(reviewDetail(store, r.id)).includes('base64'));
    return r.id;
  });
  try {
    const request = { message: '看看批注', reviewIds: [event.id, ...drawings] };
    await assert.rejects(chat.send(request), /发送失败/);
    assert.equal(chat.state().messages.filter((m) => m.type === 'user').length, 0);
    reject = false;
    chat.setAuto(true);
    chat.enqueue([event]);
    assert.equal(chat.state().pendingAnalysis, 1);
    await chat.send(request);
    assert.equal(chat.state().pendingAnalysis, 0);
    assert.equal(chat.state().messages.filter((m) => m.type === 'user').length, 1);
    assert.equal(inputs.length, 1);
    const text = inputs[0][0].text;
    assert(text.length < 104000);
    assert.match(text, /button-a/);
    assert.match(text, /button-b/);
    assert.match(text, /检查按钮/);
    assert.match(text, /"truncated":true/);
    assert(!text.includes('base64'));
    chat.event('turn/completed', { threadId: 'fixture', turn: { id: 'accepted', status: 'completed' } });
  } finally {
    await chat.close();
  }
});

test('submit is idempotent, authority stays outside MCP and only committed artifacts are readable', async (t) => {
  const { jobs, store, project, req } = setup(t);
  const job = jobs.create(req);
  assert.throws(() => confirm(jobs, job), /未提交/);
  assert.equal(submit(jobs, job, 'key1').state, 'waiting');
  assert.equal(submit(jobs, job, 'key1').state, 'waiting');
  assert.deepEqual(readdirSync(project.output), []);
  assert.throws(() => jobs.confirm({ jobId: job.id, planDigest: sha('tampered') }), /不匹配/);
  confirm(jobs, job);
  const saved = await settled(store, job);
  assert.equal(saved.state, 'succeeded');
  assert.equal(submit(jobs, job, 'key1').state, 'succeeded');
  assert.throws(() => submit(jobs, jobs.create(req), 'key1'), /其他计划/);
  assert.equal(readdirSync(project.output).length, 1);
  assert.equal(saved.artifacts.length, 4);
  assert.equal(jobs.artifact(job.id, 'file_0').file.approval, 'pending');
  assert.throws(() => jobs.artifact(job.id, '../file'), /不存在/);
  const target = join(project.output, job.id, saved.artifacts[0].name);
  const bytes = readFileSync(target);
  bytes[0] ^= 1;
  writeFileSync(target, bytes);
  assert.throws(() => jobs.artifact(job.id, 'file_0'), /摘要/);
});

test('candidate verification receives the clean game while source hashes and snapshots keep the preview', async (t) => {
  const { jobs, store } = setup(t);
  const game = '<!doctype html><head></head><body><button id="play">开始</button></body>';
  const preview = withAutoplayPreview(
    game,
    { name: '开局', goal: '点击开始', steps: [{ action: 'tap', target: '#play' }] },
    'window.__test = true;',
  );
  const snap = snapshot(store, preview);
  const job = jobs.request({ snapshotId: snap.id, packageIds: [snap.packages[1].id] });
  confirm(jobs, job);
  assert.equal((await settled(store, job)).state, 'succeeded');
  const { file, bytes } = jobs.artifact(job.id, 'file_0');
  assert.equal(bytes.toString(), game + '<!-- test -->');
  assert.equal(file.sha256, sha(bytes));
  assert.equal(file.sourceSha256, sha(preview));
  assert.equal(store.blob(snap.packages[1].working), preview);
});

test('changing review evidence invalidates a waiting human confirmation', (t) => {
  const { jobs, store, req } = setup(t);
  const job = jobs.request(req);
  receiveReview(store, report);
  assert.throws(() => confirm(jobs, job), /变化/);
  assert.equal(store.job(job.id).state, 'stale');
});

test('a human can issue a short numerical grant only for the exact frozen sources and keys', async (t) => {
  const { jobs, store, req } = setup(t);
  const job = jobs.request(req);
  assert.throws(() => confirm(jobs, job, { [key]: { min: -1, max: 8 } }), /授权范围/);
  confirm(jobs, job, { [key]: { min: 6, max: 9 } });
  await settled(store, job);
  const request = (n, k) => submit(jobs, jobs.create({ ...req, overrides: { [key]: n } }), k);
  assert.equal(request(10, 'outside').state, 'waiting');
  for (let i = 0; i < 3; i++) {
    const next = request(8, 'num' + i);
    assert.equal(next.state, 'queued');
    assert.equal((await settled(store, next)).state, 'succeeded');
  }
  assert.equal(request(9, 'exhausted').state, 'waiting');
  assert.equal(jobs.activeGrant, null);
});

test('failed and cancelled batches discard staging without publishing a partial ZIP', async (t) => {
  const { jobs, store, project, req } = setup(t, async () => ({
    async check(input) {
      await delay(15);
      if (input.name === 'b.html') throw Error('启动失败');
      return { html: input.html };
    },
    async close() {},
  }));
  const failed = jobs.request(req);
  confirm(jobs, failed);
  const status = await settled(store, failed);
  assert.equal(status.state, 'failed');
  assert.match(status.error, /启动失败/);
  assert.deepEqual(readdirSync(project.output), []);
  const cancelled = jobs.request(req);
  confirm(jobs, cancelled);
  await delay(4);
  jobs.cancel(cancelled.id);
  await jobs.running?.done;
  assert.equal(store.job(cancelled.id).state, 'cancelled');
  assert.deepEqual(readdirSync(project.output), []);
});

test('the practice build uses a private source copy and leaves the distributed example unchanged', async (t) => {
  const dir = scratch(t);
  const project = createProject({ dataDir: dir });
  const changed = demo.replace('>领取积分</button>', '>领取奖励</button>');
  assert.notEqual(changed, demo);
  writeFileSync(join(project.root, 'source.html'), changed);
  await runBuild(project, new AbortController().signal);
  assert.equal(readFileSync(join(project.root, project.entry), 'utf8'), changed);
  createProject({ dataDir: dir });
  assert.equal(readFileSync(join(project.root, 'source.html'), 'utf8'), changed);
  assert.equal(readFileSync('examples/approval-demo.html', 'utf8'), demo);
});

test('restarting the service retains evidence and never re-executes abandoned jobs', async (t) => {
  const project = createProject({ dataDir: scratch(t) });
  const store = new Store(project);
  const input = snapshot(store);
  const jobs = new Jobs(store, release, () => {}, fake);
  const [event] = receiveReview(store, report);
  const job = jobs.request({ snapshotId: input.id });
  store.putJob({ ...job, state: 'running' });
  store.close();
  const reopened = new Store(project);
  const live = new Jobs(reopened, release, () => {}, fake);
  assert.equal(reopened.review(event.id).payload.scene_note, report.scene_note);
  assert.equal(reopened.job(job.id).state, 'interrupted');
  assert.equal(live.activeGrant, null);
  await live.close();
  reopened.close();
});

test('file discovery exposes capabilities only and cannot redeem an HTTP ticket or read state', async (t) => {
  const dataDir = scratch(t, () => s.close());
  const s = await startService({ port: 0, dataDir, browser: true, cli: { error: 'test' } });
  const path = '/launcher/status';
  const headers = { Origin: 'null' };
  const found = await fetch(s.origin + path, { headers });
  assert.equal(found.status, 200);
  assert.equal(found.headers.get('access-control-allow-origin'), 'null');
  assert.equal(found.headers.has('access-control-allow-credentials'), false);
  assert.equal(found.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await found.json(), { service: 'playable-workbench', protocol: 1, inline: true });
  assert.equal(s.chat.status, 'offline');
  const other = await fetch(s.origin + path, { headers: { Origin: 'https://example.org' } });
  assert.equal(other.status, 403);
  assert.equal(other.headers.has('access-control-allow-origin'), false);
  const key = s.link().split('#pair=')[1];
  for (const endpoint of ['/launcher/pair', '/api/pair', '/api/state', '/api/chat/connect', '/mcp']) {
    const res = await fetch(s.origin + endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers.has('access-control-allow-origin'), false);
  }
  const pair = await fetch(s.origin + '/api/pair', {
    method: 'POST',
    headers: { Origin: s.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  });
  assert.equal(pair.status, 200);
});

test('the private desktop process does not expose browser discovery', async (t) => {
  const dataDir = scratch(t, () => s.close());
  const s = await startService({ port: 0, dataDir, desktop: true, cli: { error: 'test' } });
  const response = await fetch(s.origin + '/launcher/status', { headers: { Origin: 'null' } });
  assert.equal(response.status, 405);
  assert.equal(response.headers.has('access-control-allow-origin'), false);
});

test('launcher pairs once, native and browser credentials are disjoint, untrusted origins fail', async (t) => {
  const dataDir = scratch(t, () => s.close());
  const s = await startService({ port: 0, dataDir, cli: { error: 'test' } });
  const key = s.link().split('#pair=')[1];
  const native = locateService(s.project).cliToken;
  const post = (path, data = {}, origin = s.origin, token) =>
    fetch(s.origin + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(origin ? { Origin: origin } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(data),
    });
  const { token } = await (await post('/api/pair', { key })).json();
  assert(token);
  assert.equal((await post('/api/pair', { key })).status, 401);
  assert.equal((await post('/api/state', {}, s.origin, token)).status, 200);
  assert.equal((await post('/api/state', {}, s.origin, native)).status, 401);
  assert.equal((await post('/api/state', {}, 'null', token)).status, 403);
  assert.equal((await post('/mcp', {}, 'https://example.org', native)).status, 403);
  assert.equal((await post('/mcp', {}, null, token)).status, 401);
  assert.equal((await post('/launcher/pair', {}, null, native)).status, 401);
  assert.equal((await post('/api/confirm', {}, null, native)).status, 403);
  assert.equal((await post('/api/blob/' + hash, {}, s.origin, token)).status, 400);
  const ws = new WebSocket(s.origin.replace('http:', 'ws:') + '/events', ['wb-v2', token], {
    origin: 'null',
  });
  await new Promise((done, reject) => {
    ws.once('error', (e) => (e.message.includes('403') ? done() : reject(e)));
    ws.once('open', () => reject(Error('unauthorized socket')));
  });
  assert.deepEqual((await dispatchTool(s, 'wb_knowledge_search', {})).results, []);
  await post(
    '/api/library',
    {
      items: [{ id: 'x', title: '积分类', kind: 'hud', tags: [], state: 'current', private: 'DO_NOT_SHARE' }],
    },
    s.origin,
    token,
  );
  const lib = await dispatchTool(s, 'wb_knowledge_search', { query: '积分' });
  assert.equal(lib.results.length, 1);
  assert.equal(lib.results[0].private, undefined);
  await assert.rejects(startService({ port: 0, dataDir, cli: { error: 'test' } }), /已有协同服务/);
  assert.equal(locateService(s.project).cliToken, native);
});
