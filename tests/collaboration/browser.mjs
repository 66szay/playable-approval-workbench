/** End-to-end on the bundled demo only. Each case gets a fresh project and profile. */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startService, locateService } from '../../companion/service.js';
import { sha } from '../../companion/common.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const demo = readFileSync('examples/approval-demo.html');
const out = resolve('evidence/collaboration');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const wait = async (test, message, ms = 12000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await test();
    if (result) return result;
    await delay(85);
  }
  throw Error(message);
};
const results = [];
async function run(edition) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-ui-'));
  const service = await startService({ dataDir, port: 0 });
  const { origin, store } = service;
  const client = new Client({ name: 'workbench-ui-test', version: '2.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {
    requestInit: {
      headers: { Authorization: 'Bearer ' + locateService(service.project).cliToken },
    },
  });
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const p = await context.newPage();
  const errors = [];
  p.setDefaultTimeout(8000);
  const $ = (selector) => p.locator(selector);
  const click = (selector) => $(selector).click();
  const button = (name, root = '#co-dialog') =>
    $(root).getByRole('button', { name, exact: true }).first().click();
  const snap = (name) => p.screenshot({ path: join(out, edition + '-' + name + '.png'), fullPage: true });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert(!result.isError, JSON.stringify(result.structuredContent).slice(0, 350));
    return result.structuredContent;
  };
  try {
    await client.connect(transport);
    assert.equal((await client.listTools()).tools.length, 10);
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    p.on('response', async (r) => {
      if (r.status() >= 400)
        errors.push(
          r.url().split('#')[0] + ' ' + r.status() + ' ' + (await r.text().catch(() => '')).slice(0, 120),
        );
    });
    await p.goto(service.link(edition));
    await $('#co-online').waitFor();
    assert(!p.url().includes('pair'));
    await wait(() => store.get('snapshot'), '初始快照未生成');
    const initial = await call('wb_context_get');
    assert.equal(initial.snapshot.packages[0].hash, sha(demo));
    assert.equal(initial.snapshot.parameters.length, 3);
    await snap('home');
    await click('#co-sync');
    await p.waitForTimeout(450);
    await click('[data-work=packages]');
    await $('#pkg-files').setInputFiles({
      name: 'demo-B.html',
      mimeType: 'text/html',
      buffer: Buffer.concat([demo, Buffer.from('\n<!-- second -->')]),
    });
    const s = await wait(() => {
      const s = store.get('snapshot');
      if (s?.packages?.length === 2 && !store.get('dirty')) return s;
    }, '第二份包未同步');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('积分按钮可点击。');
    await $('#pkg-param-note').fill('每次领取从 2 调整到 7，保留布局。');
    await $('#pkg-reviewer').fill('仅自动回归夹具');
    const decision = await Promise.all([p.waitForEvent('download'), click('#pkg-approval [value=changes]')]);
    const report = JSON.parse(readFileSync(await decision[0].path()));
    const records = await call('wb_events_list', { kinds: ['review.changes'], afterSeq: 0, waitMs: 5000 });
    assert.equal(records.events.length, 1);
    const change = await call('wb_review_get', {
      reportId: records.events[0].id,
      expectedSha256: report.html_sha256,
    });
    assert(change.bound);
    assert.equal(change.content.param_note, report.param_note);
    writeFileSync(join(service.project.inbox, 'workbench.changes (1).json'), JSON.stringify(report, null, 2));
    await click('#co-tab');
    await click('[data-co-view=reviews]');
    await $('#co-records [data-event]').first().waitFor();
    await button('引用到对话', '#co-records');
    await $('#co-refs button').first().waitFor();
    await snap('review');
    const plan = await call('wb_batch_plan', {
      snapshotId: s.id,
      overrides: { 'reward.points': 7 },
      name: '积分候选',
    });
    const submission = {
      planId: plan.planId,
      planDigest: plan.planDigest,
      idempotencyKey: 'browser-check-v1',
    };
    const job = await call('wb_batch_submit', submission);
    assert.equal(job.state, 'waiting');
    assert.equal((await call('wb_batch_submit', submission)).jobId, job.jobId);
    await click('[data-co-view=jobs]');
    await button('核对并确认', '#co-task-list');
    await snap('confirm');
    await button('确认导出 2 份');
    await wait(
      () => ['succeeded', 'failed', 'stale'].includes(store.job(job.jobId).state),
      '双包导出未完成',
      46000,
    );
    const completed = await call('wb_job_get', { jobId: job.jobId });
    assert.equal(completed.state, 'succeeded', completed.error);
    const items = (await call('wb_artifacts_list', { jobId: job.jobId })).artifacts;
    assert.equal(items.length, 4);
    assert(
      items
        .filter((i) => i.kind === 'html')
        .every((i) => i.checks[0].after === 7 && i.approval === 'pending'),
    );
    assert.equal(store.list({ kinds: ['review.changes'] }).events.length, 1);
    await button('查看产物', '#co-task-list');
    await snap('artifacts');
    const [archive] = await Promise.all([p.waitForEvent('download'), button('下载')]);
    assert.equal(archive.suggestedFilename(), '积分候选.zip');
    assert.equal(sha(readFileSync(await archive.path())), items.find((i) => i.kind === 'zip').sha256);
    await button('载入复验');
    await wait(() => store.get('snapshot')?.packages[0]?.hash === items[0].sha256, '候选没有重新成为原件');
    const game = p.frameLocator('#game-frame');
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').textContent(), '7');
    await click('[data-work=packages]');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('新候选已核对');
    await $('#pkg-param-note').fill('单次领取 7 分');
    await $('#pkg-reviewer').fill('自动回归夹具');
    const [receipt] = await Promise.all([p.waitForEvent('download'), click('#pkg-approval [value=approve]')]);
    assert.equal(JSON.parse(readFileSync(await receipt.path())).html_sha256, items[0].sha256);
    await wait(() => store.list({ kinds: ['review.approved'] }).events.length, '新候选的审批未同步');
    await click('#co-tab');
    await click('[data-co-view=jobs]');
    await click('#co-plan');
    await button('＋ 添加参数');
    await $('#co-dialog .co-field select').selectOption('reward.points');
    await $('#co-dialog .co-field input').fill('8');
    await button('＋ 增加一组参数');
    await $('#co-dialog-body .co-card').last().getByText('＋ 添加参数', { exact: true }).click();
    await $('#co-dialog .co-field select').last().selectOption('reward.points');
    await $('#co-dialog .co-field input').last().fill('10');
    await snap('variants');
    await button('预检并查看差异');
    await $('#co-dialog').getByText('确认导出 2 份', { exact: true }).waitFor();
    await click('#co-close');
    const manual = store.jobs(1)[0];
    assert.equal(manual.plan.outputs.length, 2);
    await click('[data-work=params]');
    const control = $('[data-path="reward.points"] input[type=number]').first();
    await control.waitFor({ state: 'attached' });
    if (!(await control.isVisible())) await click('details:has([data-path="reward.points"]) summary');
    await control.fill('9');
    await control.press('Tab');
    await wait(() => store.job(manual.id).state === 'stale', '变更后仍持有过期授权');
    await wait(() => store.get('snapshot').changes['reward.points'] === 9, '参数修改未同步');
    await click('[data-work=codex]');
    await click('[data-co-view=chat]');
    await click('#co-sessions');
    await snap('settings');
    await click('#co-close');
    for (const [width, height] of [
      [1600, 900],
      [1280, 720],
      [1024, 768],
      [900, 800],
      [780, 720],
      [390, 844],
      [320, 740],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(210);
      const layout = await p.evaluate(() => {
        const main = document.getElementById('codex-pane');
        return [
          document.documentElement.scrollWidth,
          main.clientHeight,
          main.scrollWidth - main.clientWidth,
          document.querySelector('#co-send').getBoundingClientRect().width,
        ];
      });
      if (width === 390) await snap('mobile');
      assert(
        layout[0] <= width + 2 && layout[1] > 290 && layout[2] < 5 && layout[3] > 20,
        '协同区异常 ' + width + ' ' + layout.join('/'),
      );
    }
    assert.deepEqual(errors, []);
    results.push({
      edition,
      status: 'passed',
      snapshot: s.id,
      approval: change.content.decision,
      files: items,
      manualStale: true,
      errors,
    });
  } catch (e) {
    console.log(
      edition,
      errors,
      await $('#co-notice').textContent(),
      await $('#co-dialog-error').textContent(),
    );
    await snap('failure');
    throw e;
  } finally {
    await context.close();
    await client.close();
    await service.close();
    rmSync(dataDir, { force: true, recursive: true });
  }
}
try {
  for (const edition of ['full', 'lite']) {
    await run(edition);
    console.log(edition, 'passed');
  }
  writeFileSync(join(out, 'browser.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
