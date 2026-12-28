// Real service, two browser editions and a temporary managed project. Only
// Codex RPC is simulated, including a slow acknowledgement of the first turn.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';
import { addVersion, project } from '../../src/projects/model.js';

const output = 'evidence/collaboration';
const full = 'danger-full-access';
const a = '调整角色动作';
const b = '优化关卡布局';
const tab = '#co-conversations [role=tab]';

function mockCodex(root) {
  const first = Promise.withResolvers();
  const starts = [], turns = [], stops = [], steers = [], responses = [];
  function processFactory({ cwd, onEvent, onRequest, connection }) {
    let owner;
    return {
      async initialize() {},
      async close() {},
      send(answer) {
        responses.push({ threadId: owner.threadId, ...answer });
      },
      async request(method, params) {
        if (method === 'account/read') return { requiresOpenaiAuth: false };
        if (method === 'thread/start' || method === 'thread/resume') {
          assert.equal(cwd, root);
          assert.equal(params.cwd, root);
          const { sandbox, approvalPolicy } = params;
          assert.equal(approvalPolicy, sandbox === full ? 'never' : 'on-request');
          const type = sandbox === full ? 'dangerFullAccess' : 'readOnly';
          const threadId = params.threadId || 'thread-' + starts.length;
          owner = { threadId, sandbox, approvalPolicy, connection, method };
          starts.push(owner);
          return {
            cwd, thread: { id: threadId }, sandbox: { type }, approvalPolicy,
            approvalsReviewer: 'user', model: 'fixture',
          };
        }
        const { threadId } = owner;
        assert.equal(params.threadId, threadId);
        if (method === 'turn/start') {
          assert.equal(params.approvalPolicy, owner.approvalPolicy);
          assert.equal(params.sandboxPolicy.type, owner.sandbox === full ? 'dangerFullAccess' : 'readOnly');
          assert.equal(params.cwd, root);
          const turnId = 'turn-' + turns.length;
          // The same item ID is deliberate. It must only identify a message
          // within one conversation, even as background deltas keep arriving.
          const item = { id: 'reply', type: 'agentMessage' };
          const event = (name, data) => onEvent(name, { threadId, turnId, ...data });
          const delta = (text) => event('item/agentMessage/delta', { itemId: item.id, delta: text });
          const finish = (text) => {
            if (text) event('item/completed', { item: { ...item, text } });
            event('turn/completed', { turn: { id: turnId, status: text ? 'completed' : 'interrupted' } });
          };
          const ask = () => onRequest({
            id: 1, method: 'item/tool/requestUserInput',
            params: { threadId, turnId, questions: [{ id: 'action', question: '要调整哪个动作？' }] },
          });
          turns.push({ threadId, turnId, delta, finish, ask, text: params.input[0].text });
          const turn = { id: turnId, status: 'inProgress' };
          event('turn/started', { turn });
          event('item/started', { item });
          delta(turns.length === 1 ? '正在检查角色动作。' : '正在检查关卡布局。');
          if (turns.length === 1) await first.promise;
          return { turn };
        }
        if (method === 'turn/steer') {
          steers.push({ threadId, turnId: params.expectedTurnId, text: params.input[0].text });
          return { turnId: params.expectedTurnId };
        }
        assert.equal(method, 'turn/interrupt');
        const target = turns.find((t) => t.threadId === threadId && t.turnId === params.turnId);
        stops.push(threadId);
        target.finish();
        return {};
      },
    };
  }
  return { processFactory, first, starts, turns, stops, steers, responses };
}

async function verify(browser, edition) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'wb-parallel-')));
  const root = join(home, 'game');
  const manifest = project({ name: '森林探险' });
  const entry = Buffer.from('<html><body>Forest</body></html>');
  addVersion(manifest, { title: '初始版本', kind: 'starter' }, [
    { name: 'index.html', paths: ['index.html'], sha256: sha(entry), size: entry.length },
  ]);
  mkdirSync(join(root, '.workbench'), { recursive: true });
  writeFileSync(join(root, '.workbench/project.json'), JSON.stringify(manifest));
  writeFileSync(join(root, 'index.html'), entry);
  const { processFactory, first, starts, turns, stops, steers, responses } = mockCodex(root);
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(8000);
  const errors = [], dialogs = [];
  const $ = (selector) => page.locator(selector);
  const click = (selector) => $(selector).click();
  const input = $('#co-text');
  const messages = $('#co-messages');
  const attached = $('#co-attachments .co-attachment');
  const mode = (name) => $('#co-mode').filter({ hasText: name }).waitFor();
  const snap = (name) => $('#codex-pane').screenshot({
    path: join(output, 'parallel-' + name + '-' + edition + '.png'), animations: 'disabled',
  });
  async function draft(text, name) {
    await input.fill(text);
    await $('#co-files').setInputFiles({
      name, mimeType: 'text/html', buffer: Buffer.from('<html>' + name + '</html>'),
    });
    await attached.filter({ hasText: name }).waitFor();
  }
  async function switchTo(index) {
    await $(tab).nth(index).click();
    await page.waitForFunction(({ tab, index }) =>
      document.querySelectorAll(tab)[index]?.getAttribute('aria-selected') === 'true', { tab, index });
  }
  async function submit() {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/chat/send')),
      click('#co-send'),
    ]);
    assert.equal(response.status(), 200, await response.text());
    await page.waitForFunction(() => document.querySelector('#co-text').value === '');
  }
  let app;
  try {
    app = await startService({
      port: 0, dataDir: join(home, 'data'), project: root, cli: { version: 'fixture' }, processFactory,
    });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      return dialog.accept();
    });
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(app.link(edition));
    await click('#co-tab');
    await mode('完全访问');
    // Hold the actual upload open, then leave the tab before turn/start.
    const upload = Promise.withResolvers();
    await page.route('**/api/chat/upload/**', async (route) => {
      await upload.promise;
      await route.continue();
    }, { times: 1 });
    await draft(a, '动作.html');
    const uploading = page.waitForRequest((r) => r.url().includes('/api/chat/upload/'));
    await click('#co-send');
    await uploading;
    await click('#co-new');
    await $(tab).nth(1).waitFor();
    upload.resolve();
    await $(tab).first().filter({ hasText: a }).waitFor();
    await mode('完全访问');
    assert.equal(await input.inputValue(), '');
    assert.equal(await attached.count(), 0);
    assert.equal(await messages.locator('.co-msg').count(), 0);
    await draft(b, '布局.html');
    // Neither draft has a Codex thread ID yet. Only the tab IDs differ.
    await click('#co-new');
    await $(tab).nth(2).waitFor();
    assert.equal(await input.inputValue(), '');
    assert.equal(await attached.count(), 0);
    await switchTo(0);
    await messages.getByText('正在检查角色动作。').waitFor();
    await switchTo(1);
    assert.equal(await input.inputValue(), b);
    assert.deepEqual(await attached.locator('strong').allTextContents(), ['布局.html']);
    await submit();
    assert.deepEqual(dialogs, [], '新建对话与发送时无需重复选择权限');
    assert.deepEqual(starts.map((s) => s.sandbox), [full, full]);
    assert.ok(starts[0].connection.token !== starts[1].connection.token);
    assert.equal(turns.length, 2);
    assert.notEqual(turns[0].threadId, turns[1].threadId);
    assert.deepEqual(turns.map((t) => JSON.parse(t.text.split('\n').at(-1)).files.map((f) => f.name)),
      [['动作.html'], ['布局.html']]);
    assert.deepEqual(stops, []);
    await draft('保留入口位置', '入口.html');
    const firstReply = page.waitForResponse((r) => r.url().endsWith('/api/chat/send'));
    first.resolve();
    assert.equal((await firstReply).status(), 200);
    turns[0].delta('已定位到跳跃动画。');
    turns[1].delta('先保留原有路径。');
    await messages.getByText('正在检查关卡布局。先保留原有路径。').waitFor();
    assert.doesNotMatch(await messages.innerText(), /角色动作|跳跃动画/);
    assert.equal(await $('#co-conversations [data-close-tab]:disabled').count(), 2);
    await snap('running');
    turns[0].ask();
    await $('#co-attention').getByText('切换查看').click();
    await $('#co-attention').getByText('查看请求').click();
    await $('#co-dialog input').fill('跳跃');
    await $('#co-dialog').getByText('提交回答').click();
    await $('#co-dialog').waitFor({ state: 'hidden' });
    assert.equal(responses.length, 1);
    assert.equal(responses[0].threadId, turns[0].threadId);
    assert.deepEqual(responses[0].result.answers.action.answers, ['跳跃']);
    await messages.getByText('正在检查角色动作。已定位到跳跃动画。').waitFor();
    assert.doesNotMatch(await messages.innerText(), /关卡布局|原有路径/);
    assert.equal(await input.inputValue(), '');
    assert.equal(await attached.count(), 0);
    await input.fill('只调跳跃');
    await submit();
    assert.deepEqual(steers, [{ threadId: turns[0].threadId, turnId: turns[0].turnId, text: '只调跳跃' }]);
    await switchTo(1);
    assert.equal(await input.inputValue(), '保留入口位置');
    assert.deepEqual(await attached.locator('strong').allTextContents(), ['入口.html']);
    await $(tab).nth(2).hover();
    await $('#co-conversations [data-close-tab]').nth(2).click();
    await $(tab).nth(2).waitFor({ state: 'detached' });
    await click('#co-stop');
    await $('#co-stop').waitFor({ state: 'hidden' });
    assert.deepEqual(stops, [turns[1].threadId]);
    turns[0].delta('动作已调好。');
    await switchTo(0);
    await messages.getByText(/已定位到跳跃动画。动作已调好。/).waitFor();
    await $('#co-stop').waitFor();
    await switchTo(1);
    turns[0].finish('已完成跳跃动作调整。');
    await $('#co-conversations [data-status="有新回复"]').waitFor();
    await switchTo(0);
    await messages.getByText('已完成跳跃动作调整。').waitFor();
    assert.equal(await $('#co-conversations [data-status="有新回复"]').count(), 0);
    await switchTo(1);
    await input.fill('');
    await click('#co-attachments .co-attachment-remove');
    await $(tab).nth(1).hover();
    await $('#co-conversations [data-close-tab]').nth(1).click();
    await $(tab).nth(1).waitFor({ state: 'detached' });
    await click('#co-sessions');
    await $('#co-dialog .co-card').filter({ hasText: b }).locator('button').click();
    await messages.getByText(/已停止本轮对话/).waitFor();
    await mode('完全访问');
    await input.fill('继续调整布局');
    await submit();
    assert.equal(starts.at(-1).method, 'thread/resume');
    assert.equal(starts.at(-1).threadId, turns[1].threadId);
    assert.equal(starts.at(-1).sandbox, full);
    // Reconnect the same paired page during a live turn. It should recover
    // the selected thread, streamed text and access level without a new send.
    await page.reload();
    await click('#co-tab');
    await mode('完全访问');
    await $('#co-stop').waitFor();
    await messages.getByText('正在检查关卡布局。').waitFor();
    assert.equal(await $(tab).count(), 2);
    assert.equal(turns.length, 3);
    turns.at(-1).finish('布局已调整。');
    await messages.getByText('布局已调整。').waitFor();
    await click('#co-agent');
    await click('.co-choice[data-mode=read-only]');
    await mode('只读');
    await input.fill('检查关卡设计');
    await submit();
    assert.equal(starts.at(-1).sandbox, 'read-only');
    turns.at(-1).finish('已检查关卡设计。');
    await messages.getByText('已检查关卡设计。').waitFor();
    await switchTo(0);
    await mode('完全访问');
    await switchTo(2);
    await mode('只读');
    await click('#co-new');
    await $(tab).nth(3).waitFor();
    await mode('完全访问');
    await snap('tabs');
    assert.deepEqual(stops, [turns[1].threadId]);
    assert.deepEqual(errors, []);
    console.log(edition, 'parallel chats, streaming, delayed send, drafts, steering, stop and history passed');
  } catch (error) {
    console.error(edition, errors, await $('#co-notice').textContent(), await messages.innerText());
    await snap('failed').catch(() => {});
    throw error;
  } finally {
    first.resolve();
    await page.close();
    await app?.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const edition of ['full', 'lite']) await verify(browser, edition);
} finally {
  await browser.close();
}
