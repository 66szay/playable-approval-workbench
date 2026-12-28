// Exercise the full service → two real app-server processes → loopback SSE.
// No real model, credentials, game project or browser profile are used.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexProcess } from '../../companion/codex-process.js';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';
import { addVersion, project } from '../../src/projects/model.js';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'wb-parallel-cli-')));
const root = join(home, 'game');
const modelName = 'workbench-fixture';
const active = new Set(), starts = [], controllers = new Map();
const partial = (key) => '已开始任务 ' + key + '。';
const answer = (key) => partial(key) + '已完成。';
let app, failure;

const model = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.startsWith('/v1/responses')) {
    res.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.model, modelName);
    const key = JSON.stringify(body.input.at(-1)).match(/parallel-probe-([AB])/)?.[1];
    assert.ok(key && !controllers.has(key), '每个任务只应发出一次本机模型请求');
    const response = { id: 'resp_' + key };
    const item = { id: 'msg_' + key, type: 'message', role: 'assistant', content: [] };
    const send = (data) => res.write('data: ' + JSON.stringify(data) + '\n\n');
    const delta = (text) => send({
      type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: text,
    });
    active.add(key);
    res.once('close', () => active.delete(key));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    send({ type: 'response.created', response });
    send({ type: 'response.output_item.added', output_index: 0, item });
    delta(partial(key));
    // Keep both responses open until the test has actually stopped B.
    controllers.set(key, () => {
      assert.ok(active.has(key));
      delta('已完成。');
      item.content = [{ type: 'output_text', text: answer(key) }];
      send({ type: 'response.output_item.done', output_index: 0, item });
      send({ type: 'response.completed', response: { ...response, output: [item] } });
      res.end();
    });
  } catch (error) {
    failure = error;
    res.end();
  }
});

class ObservedProcess extends CodexProcess {
  async request(method, ...args) {
    if (method === 'thread/start' || method === 'turn/start') {
      const expected = process.platform === 'win32' ? realpathSync.native(root) : root;
      assert.equal(this.cwd, expected);
      assert.equal(args[0].cwd, expected);
      if (method === 'turn/start') assert.equal(args[0].sandboxPolicy.type, 'dangerFullAccess');
    }
    const result = await super.request(method, ...args);
    if (method === 'thread/start') {
      const { sandbox, approvalsReviewer, approvalPolicy, model } = result;
      assert.equal(model, modelName, '未加载临时模型配置，禁止继续发送');
      assert.equal(sandbox.type, 'dangerFullAccess');
      assert.equal(approvalPolicy, 'never');
      assert.equal(approvalsReviewer, 'user');
      starts.push({ pid: this.proc.pid, sandbox: sandbox.type, approvalPolicy, approvalsReviewer });
    }
    return result;
  }
}

async function waitFor(test, label) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (failure) throw failure;
    if (await test()) return;
    await delay(80);
  }
  throw Error('等待超时 · ' + label + ' · ' + app.chat.error);
}

try {
  await new Promise((done) => model.listen(0, '127.0.0.1', done));
  const url = 'http://127.0.0.1:' + model.address().port + '/v1';
  for (const name of Object.keys(process.env))
    if (/^OPENAI_|^CODEX_|PROXY/i.test(name)) delete process.env[name];
  process.env.CODEX_HOME = join(home, 'cli');
  process.env.OPENAI_BASE_URL = url;
  process.env.NO_PROXY = 'localhost,127.0.0.1';
  process.env.HTTPS_PROXY = process.env.HTTP_PROXY = 'http://127.0.0.1:1';
  mkdirSync(process.env.CODEX_HOME);
  writeFileSync(join(process.env.CODEX_HOME, 'config.toml'), [
    'model = "' + modelName + '"',
    'model_provider = "local_fixture"',
    'check_for_update_on_startup = false',
    '[analytics]',
    'enabled = false',
    '[model_providers.local_fixture]',
    'name = "Loopback SSE"',
    'base_url = "' + url + '"',
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    'supports_websockets = false',
    'requires_openai_auth = false',
  ].join('\n'));
  const entry = Buffer.from('<html><body>Parallel</body></html>');
  const manifest = project({ name: '并行会话临时工程' });
  addVersion(manifest, { title: '初始版本', kind: 'starter' }, [
    { name: 'index.html', paths: ['index.html'], sha256: sha(entry), size: entry.length },
  ]);
  mkdirSync(join(root, '.workbench'), { recursive: true });
  writeFileSync(join(root, '.workbench/project.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'index.html'), entry);
  app = await startService({
    port: 0, dataDir: join(home, 'data'), project: root, codex: process.argv[2],
    processFactory: (options) => new ObservedProcess(options),
  });
  let token;
  const api = async (path, data = {}) => {
    const reply = await fetch(app.origin + '/api/' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Origin: app.origin,
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(data),
    });
    const result = await reply.json();
    assert.equal(reply.status, 200, path + ' · ' + result.message);
    return result;
  };
  token = (await api('pair', { key: app.pair().key })).token;
  const state = async () => (await api('state')).chat;
  const streaming = (chat, key) => chat.messages.some((m) => m.type === 'assistant' && m.text === partial(key));
  const a = await state();
  assert.equal(a.mode, 'danger-full-access');
  const taskA = await api('chat/send', { tabId: a.tabId, message: 'parallel-probe-A' });
  await waitFor(async () => streaming(await state(), 'A'), 'A 开始输出');
  const b = await api('chat/select');
  assert.equal(b.mode, 'danger-full-access');
  assert.notEqual(a.tabId, b.tabId);
  const taskB = await api('chat/send', { tabId: b.tabId, message: 'parallel-probe-B' });
  assert.notEqual(taskA.threadId, taskB.threadId);
  assert.equal(starts.length, 2);
  assert.notEqual(starts[0].pid, starts[1].pid);
  await waitFor(async () => streaming(await state(), 'B'), 'B 开始输出');
  const back = await api('chat/focus', { tabId: a.tabId });
  assert.equal(back.mode, 'danger-full-access');
  assert.equal(back.turnId, taskA.turnId);
  assert.ok(streaming(back, 'A'));
  const concurrentStreams = active.size;
  assert.equal(concurrentStreams, 2);
  assert.equal(back.tabs.filter((t) => t.busy).length, 2);
  await api('chat/stop', { tabId: b.tabId, turnId: taskB.turnId });
  await waitFor(async () => !(await state()).tabs.find((t) => t.tabId === b.tabId).busy, 'B 独立中断');
  const stopped = await api('chat/focus', { tabId: b.tabId });
  assert.ok(stopped.messages.some((m) => m.type === 'notice' && m.text.includes('已停止')));
  assert.ok(stopped.tabs.find((t) => t.tabId === a.tabId).busy);
  assert.ok(active.has('A'));
  controllers.get('A')();
  await waitFor(async () => (await state()).tabs.every((t) => !t.busy), 'A 独立完成');
  const done = await api('chat/focus', { tabId: a.tabId });
  assert.ok(done.messages.some((m) => m.status === 'completed' && m.text === answer('A')));
  assert.ok(!JSON.stringify(done.messages).includes('parallel-probe-B'));
  assert.ok(!JSON.stringify(stopped.messages).includes('parallel-probe-A'));
  const report = {
    status: 'passed', cli: app.chat.cli.version, fixture: 'Local Responses SSE only, temporary CODEX_HOME and project',
    processes: starts.length, starts: starts.map(({ pid, ...mode }) => mode),
    concurrentStreams, interrupted: 'B', completed: 'A', isolatedHistory: true,
  };
  mkdirSync('evidence/collaboration', { recursive: true });
  writeFileSync('evidence/collaboration/parallel-cli.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  await app?.close();
  model.close();
  model.closeAllConnections();
  rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
