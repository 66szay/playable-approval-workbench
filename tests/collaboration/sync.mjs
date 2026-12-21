import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { dispatchTool } from '../../companion/mcp.js';

const { zipSync } = createRequire(import.meta.url)('../../vendor/fflate/fflate-0.8.2.min.js');
const out = 'evidence/collaboration';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function check(edition) {
  const directory = mkdtempSync(join(tmpdir(), 'wb-sync-'));
  const calls = [],
    answers = [],
    failures = [];
  let rpc,
    requests = 0;
  const service = await startService({
    dataDir: directory,
    port: 0,
    cli: { version: 'codex-cli fixture' },
    processFactory: (cfg) => {
      rpc = {
        initialize: async () => ({}),
        close: async () => {},
        send: (data) => answers.push(data),
        event: cfg.onEvent,
        ask: cfg.onRequest,
        async request(method, params) {
          calls.push({ method, params });
          if (method === 'account/read') return { requiresOpenaiAuth: false, account: null };
          if (method === 'thread/start')
            return {
              cwd: service.project.root,
              sandbox: { type: 'readOnly' },
              approvalsReviewer: 'user',
              approvalPolicy: 'on-request',
              thread: { id: 'demo-thread' },
              model: 'local fixture',
            };
          if (method === 'turn/start') {
            const turn = { id: 'turn-' + ++requests };
            cfg.onEvent('turn/started', { turn, threadId: 'demo-thread' });
            return { turn };
          }
          if (method === 'turn/steer') return { turnId: params.expectedTurnId };
          throw Error('unexpected ' + method);
        },
      };
      return rpc;
    },
  });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage(),
    $ = (s) => p.locator(s),
    click = (s) => $(s).click();
  p.setDefaultTimeout(6500);
  p.on('pageerror', (e) => failures.push(e.message));
  const wait = async (fn, reason) => {
    for (let i = 0; i < 125; i++) {
      if (failures.length) throw Error(JSON.stringify(failures));
      if (await fn()) return;
      await delay(80);
    }
    throw Error(reason);
  };
  const actions = (text) => $('#co-dialog').getByRole('button', { name: text, exact: true }).first().click();
  const take = async (text) => {
    if (edition === 'full') {
      await click('[data-work=review]');
      await $('#note-text').fill(text);
      await click('#add-note');
    } else {
      await click('#brush-button');
      await $('#note-text').fill(text);
      await click('#add-note');
      await click('#close-note');
    }
  };
  try {
    await p.goto(service.link(edition));
    await wait(() => service.store.get('snapshot'), '没有初始快照');
    let blocked = false;
    await p.route('**/api/report', (route) => {
      if (!blocked) {
        blocked = true;
        return route.abort();
      }
      return route.continue();
    });
    await take('第一次记录，模拟断线后重传');
    await wait(() => blocked, '没有发出批注');
    await take('第二条 · <b>仅文本</b>');
    await wait(() => service.store.list({ kinds: ['review.annotation'] }).events.length === 2, '批注未重传');
    await click('#co-tab');
    await click('[data-co-view=reviews]');
    await $('#co-records').getByText('仅文本', { exact: false }).waitFor();
    assert.equal(await $('#co-records b').count(), 0);
    await click('[data-co-view=chat]');
    await click('#library-open');
    const library = {
      format: 'playable-knowledge',
      version: 1,
      id: 'fixture',
      name: '协同测试库',
      projects: [{ id: 'sample', name: '示例' }],
      files: [],
      entries: [
        {
          id: 'score',
          kind: 'card',
          project: 'sample',
          state: 'current',
          title: '积分卡',
          summary: '领取反馈',
          tags: ['积分'],
          userNote: 'PRIVATE',
        },
        {
          id: 'blocked',
          kind: 'card',
          project: 'sample',
          state: 'blocked',
          title: '限制条目',
          userNote: 'PRIVATE',
        },
      ],
      selected: ['score'],
    };
    await $('#kb-import-file').setInputFiles({
      name: 'sample.playkb.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from(zipSync({ 'knowledge.json': Buffer.from(JSON.stringify(library)) })),
    });
    await $('#kb-grid').getByText('积分卡', { exact: true }).first().waitFor();
    if ((await $('#kb-selected-view').innerText()) !== '已选 1') {
      await $('#kb-grid').getByText('积分卡', { exact: true }).first().click();
      await click('#kb-select');
    }
    await click('#kb-close');
    const search = () => dispatchTool(service, 'wb_knowledge_search', {});
    assert.equal((await search()).shared, 0);
    await click('#co-add');
    await actions('核对选型');
    await actions('允许 MCP 搜索这批条目');
    await wait(async () => (await search()).shared === 1, '共享选型无效');
    assert(!JSON.stringify(await search()).includes('PRIVATE'));
    await $('#co-dialog').waitFor({ state: 'hidden' });
    await click('#co-sessions');
    await actions('停止共享');
    await wait(async () => (await search()).shared === 0, '停止共享无效');
    await click('#co-dialog summary');
    await $('#co-dialog').getByLabel('本次连接自动分析新退回意见').check();
    await wait(() => service.chat.auto, '未开启自动分析');
    await click('#co-close');
    await click('[data-work=packages]');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('测试场景');
    await $('#pkg-param-note').fill('确认调整积分。');
    await $('#pkg-reviewer').fill('单元夹具');
    const [report] = await Promise.all([p.waitForEvent('download'), click('#pkg-approval [value=changes]')]);
    await report.saveAs(join(service.project.inbox, 'workbench.changes (2).json'));
    await click('#co-tab');
    await wait(() => requests === 1 && service.chat.turnId, '新退回未触发一次只读自动分析');
    const first = calls.find((c) => c.method === 'turn/start');
    assert(first.params.input[0].text.includes('确认调整积分。'));
    assert.equal(service.chat.automaticTurn, true);
    rpc.event('turn/completed', { turn: { id: 'turn-1', status: 'completed' }, threadId: 'demo-thread' });
    await delay(1200);
    assert.equal(requests, 1);
    await $('#co-text').fill('现在检查第二个问题。');
    await click('#co-send');
    await wait(() => requests === 2 && service.chat.turnId === 'turn-2', '未启动第二轮');
    await $('#co-text').fill('加入横屏预览。');
    await click('#co-send');
    await wait(
      () => calls.some((c) => c.method === 'turn/steer' && c.params.expectedTurnId === 'turn-2'),
      '没有补充进行中的轮次',
    );
    rpc.ask({
      id: 50,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'demo-thread', command: 'test' },
    });
    assert.equal(answers[0].result.decision, 'decline');
    rpc.ask({
      id: 51,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'demo-thread',
        turnId: 'turn-2',
        questions: [{ id: 'test', question: '请选择范围', options: [{ label: '横竖屏' }] }],
      },
    });
    await click('#co-attention button');
    await actions('横竖屏');
    await actions('提交回答');
    await wait(() => answers.some((a) => a.id === 51), '问题没有回传');
    assert.deepEqual(answers[1].result.answers.test.answers, ['横竖屏']);
    rpc.event('turn/completed', { turn: { id: 'turn-2', status: 'completed' }, threadId: 'demo-thread' });
    assert.deepEqual(failures, []);
    return {
      edition,
      status: 'passed',
      notes: 2,
      outboxReplay: true,
      selectionSharedThenRevoked: true,
      autoAnalysisTurns: 1,
      steer: true,
      permissionDeclined: true,
      interactiveInput: true,
      provider: 'controlled RPC fixture',
    };
  } catch (e) {
    console.log(
      edition,
      failures,
      await $('#co-notice').textContent(),
      await $('#co-dialog-error').textContent(),
    );
    await p.screenshot({ path: join(out, 'sync-error.png') });
    throw e;
  } finally {
    await ctx.close();
    await service.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}
try {
  const reports = [];
  for (const edition of ['full', 'lite']) {
    const result = await check(edition);
    console.log(result);
    reports.push(result);
  }
  writeFileSync(join(out, 'sync.json'), JSON.stringify(reports, null, 2));
} finally {
  await browser.close();
}
