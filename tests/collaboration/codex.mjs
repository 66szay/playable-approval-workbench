/** Real Codex executable and local MCP, deterministic Responses SSE instead of a cloud model. */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { locateService } from '../../companion/service.js';
import { CodexProcess } from '../../companion/codex-process.js';

const output = resolve('evidence/collaboration');
mkdirSync(output, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'wb-cli-test-'));
const state = { errors: [], tools: [], deltas: 0, turns: 0 };
let server,
  step = 0,
  task,
  review,
  slow = false,
  counter = 0;
const model = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== 'POST' || !req.url.includes('responses')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks));
    const responseId = 'resp_' + ++counter;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
    send({ type: 'response.created', response: { id: responseId } });
    const context = server.store.get('snapshot');
    const previous = body.input.at(-1);
    let name, args, answer;
    if (step === 0) {
      name = 'wb_context_get';
      args = {};
    }
    if (step === 1) {
      assert.match(previous.output, /approval-demo.html/);
      name = 'wb_review_get';
      args = { reportId: review.id, expectedSha256: review.hash };
    }
    if (step === 2) {
      assert.match(previous.output, /changes-requested/);
      name = 'wb_batch_plan';
      args = { snapshotId: context.id, name: '积分复验', overrides: { 'reward.points': 7 } };
    }
    if (step === 3) {
      task = server.store.jobs(1)[0];
      assert.equal(task.state, 'planned');
      assert.match(previous.output, new RegExp(task.planDigest));
      name = 'wb_batch_submit';
      args = { planId: task.id, planDigest: task.planDigest, idempotencyKey: 'qa-cli-turn' };
    }
    if (step === 4) {
      assert.match(previous.output, /waiting/);
      answer =
        '已读取退回记录。请在工作台确认候选导出。\n\n| 参数 | 目标 |\n| --- | --- |\n| `reward.points` | **7** |';
    }
    step++;
    let item;
    if (name) {
      state.tools.push(name);
      item = {
        type: 'function_call',
        call_id: 'call_' + counter,
        id: 'fc_' + counter,
        namespace: 'mcp__playable_workbench',
        name,
        arguments: JSON.stringify(args),
      };
      send({ type: 'response.output_item.added', output_index: 0, item });
    } else {
      answer ||= '会话已恢复，当前工程为积分练习。';
      item = { type: 'message', role: 'assistant', id: 'msg_' + counter, content: [] };
      send({ type: 'response.output_item.added', output_index: 0, item });
      send({
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: answer.slice(0, 6),
      });
      state.deltas++;
      if (slow) {
        await Promise.race([
          new Promise((done) => res.once('close', done)),
          delay(9000, undefined, { ref: false }),
        ]);
        if (res.destroyed) return;
      } else await delay(360);
      send({
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: 0,
        content_index: 0,
        delta: answer.slice(6),
      });
      item.content = [{ type: 'output_text', text: answer }];
    }
    send({ type: 'response.output_item.done', output_index: 0, item });
    send({ type: 'response.completed', response: { id: responseId, output: [item] } });
    res.end();
  } catch (e) {
    state.errors.push('fixture: ' + e.message);
    res.end();
  }
});
const wait = async (fn, ms = 24000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (state.errors.length) throw Error(state.errors.join('\n').slice(0, 650));
    if (await fn()) return;
    await delay(95);
  }
  throw Error(
    'timeout at step ' +
      step +
      ' · ' +
      server.chat.error +
      ' · ' +
      server.chat
        .state()
        .permissions.map((p) => p.title)
        .join(','),
  );
};
await new Promise((done) => model.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + model.address().port + '/v1';
for (const k of Object.keys(process.env)) if (/^OPENAI_|^CODEX_|PROXY/i.test(k)) delete process.env[k];
process.env.CODEX_HOME = join(home, 'cli');
mkdirSync(process.env.CODEX_HOME);
process.env.OPENAI_BASE_URL = url;
process.env.NO_PROXY = 'localhost,127.0.0.1';
writeFileSync(
  join(process.env.CODEX_HOME, 'config.toml'),
  [
    'model = "workbench-fixture"',
    'model_provider = "local_fixture"',
    'check_for_update_on_startup = false',
    '[model_providers.local_fixture]',
    'name = "Offline test"',
    'base_url = "' + url + '"',
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    'supports_websockets = false',
    'requires_openai_auth = false',
  ].join('\n'),
);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const p = await browser.newPage({ viewport: { width: 1440, height: 960 }, acceptDownloads: true });
p.on('pageerror', (e) => state.errors.push(e.message));
p.on('response', async (r) => {
  if (r.status() >= 400)
    state.errors.push(r.url().split('#')[0] + ' ' + (await r.text().catch(() => '')).slice(0, 150));
});
p.setDefaultTimeout(10000);
const $ = (s) => p.locator(s),
  click = (s) => $(s).click();
const resume = async () => {
  await click('#co-sessions');
  await $('#co-dialog').getByText('继续会话', { exact: true }).first().click();
  await $('#co-dialog').waitFor({ state: 'hidden' });
  await $('#co-messages .co-msg').first().waitFor();
};
const enter = async (text) => {
  await $('#co-send:not([aria-busy=true]):enabled').waitFor();
  await $('#co-text').fill(text);
  await $('#co-text').press('Enter');
};
try {
  server = await startService({ port: 0, dataDir: join(home, 'project'), codex: process.argv[2] });
  state.cli = server.chat.cli.version;
  state.fixture = 'Loopback Responses SSE. Real CLI and MCP, no cloud request.';
  const { cliToken } = locateService(server.project);
  const cp = new CodexProcess({
    binary: server.chat.cli.binary,
    cwd: server.project.root,
    connection: { endpoint: server.origin + '/mcp', token: cliToken },
    onEvent() {},
    onRequest({ method }) {
      state.errors.push(method);
    },
    onExit() {},
  });
  try {
    await cp.initialize();
    const t = await cp.request('thread/start', {
      cwd: server.project.root,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      ephemeral: true,
    });
    const threadId = t.thread.id;
    const inv = await cp.request('mcpServerStatus/list', { threadId });
    state.discovered = Object.keys(inv.data.find((v) => v.name === 'playable_workbench').tools);
    assert(state.discovered.includes('wb_review_get'));
    const result = await cp.request('mcpServer/tool/call', {
      threadId,
      server: 'playable_workbench',
      tool: 'wb_context_get',
      arguments: {},
    });
    assert.equal(result.structuredContent.projectId, server.project.id);
  } finally {
    await cp.close();
  }
  await p.goto(server.link());
  await wait(() => server.store.get('snapshot'));
  await click('[data-work=packages]');
  await click('#pkg-check');
  await $('#pkg-scene-note').fill('按钮可点击');
  await $('#pkg-param-note').fill('每次领取改成 7 分。');
  await $('#pkg-reviewer').fill('自动回归夹具');
  await click('#pkg-approval [value=changes]');
  await wait(() => (review = server.store.list({ kinds: ['review.changes'] }).events[0]));
  await click('#co-tab');
  await click('#co-connect');
  await wait(() => server.chat.status === 'connected');
  await click('#co-analyze');
  await enter('根据退回意见生成一个候选包。');
  await wait(async () => {
    if (server.chat.permissions.list().length) {
      await click('#co-attention button');
      await $('#co-dialog').getByText('仅允许本次', { exact: true }).click();
    }
    return (
      step >= 5 &&
      !server.chat.turnId &&
      server.chat.state().messages.some((m) => m.type === 'assistant' && m.status === 'completed')
    );
  });
  state.turns++;
  const { tabId, threadId: thread } = server.chat;
  const taskID = task.id;
  assert.equal(server.store.job(taskID).state, 'waiting');
  assert.equal(await $('#co-messages .co-msg[data-type=tool]').count(), 4);
  await $('#co-messages').getByText('已读取退回记录。', { exact: false }).waitFor();
  assert.equal(await $('#co-messages table td strong').textContent(), '7');
  await p.screenshot({ path: join(output, 'conversation-' + state.cli.split(' ').at(-1) + '.png') });
  await click('#co-agent');
  await click('.co-choice[data-mode=read-only]');
  await $('#co-welcome').waitFor();
  // Close the original tab so history must resume its persisted CLI thread.
  const tabs = $('#co-conversations [role=tab]');
  assert.equal(await tabs.count(), 2);
  await tabs.first().hover();
  const [closed] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/api/chat/close') && r.request().method() === 'POST'),
    $('#co-conversations [data-close-tab]').first().click(),
  ]);
  assert.equal(closed.status(), 200);
  await tabs.nth(1).waitFor({ state: 'detached' });
  await resume();
  assert.notEqual(server.chat.tabId, tabId);
  await enter('继续讨论上一条退回意见。');
  await wait(() => step === 6 && !server.chat.turnId && !server.chat.sending);
  assert.equal(server.chat.threadId, thread);
  state.turns++;
  slow = true;
  await enter('测试中断');
  await wait(() => state.deltas >= 3 && server.chat.turnId);
  await click('#co-stop');
  await wait(() => !server.chat.turnId);
  assert(server.chat.state().messages.some((m) => m.text.includes('已停止')));
  state.interrupt = true;
  slow = false;
  await p.reload();
  await $('#co-online').waitFor();
  await wait(async () => (await $('#co-messages .co-msg').count()) >= 5);
  state.reload = true;
  assert.deepEqual(state.errors, []);
  state.resume = true;
  state.status = 'passed';
  writeFileSync(
    join(output, 'protocol-' + state.cli.split(' ').at(-1) + '.json'),
    JSON.stringify(state, null, 2),
  );
  console.log(JSON.stringify(state));
} catch (e) {
  console.log(
    'error',
    state.errors.map((v) => v.slice(0, 300)),
    server?.chat?.state().messages.map((v) => [v.type, v.status, v.text.slice(0, 110)]),
  );
  await p.screenshot({ path: join(output, 'cli-test-failure.png') });
  throw e;
} finally {
  await browser.close();
  await server?.close();
  model.close();
  model.closeAllConnections();
  rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
