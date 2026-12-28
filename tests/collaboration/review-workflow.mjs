import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { dispatchTool } from '../../companion/mcp.js';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
mkdirSync('evidence/review-workflow', { recursive: true });
async function run(edition) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-approval-'));
  const service = await startService({ port: 0, dataDir, cli: { error: 'offline fixture' } });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [], downloads = [];
  const $ = (s) => page.locator(s);
  const click = (s) => $(s).click();
  const action = (label) => $('#co-dialog').getByRole('button', { name: label, exact: true }).click();
  const reviews = () => service.store.list({ kinds: ['review.annotation', 'review.changes'] }).events;
  const dialog = '#pkg-approval';
  const group = (name) => $('#co-records [data-group=' + name + ']');
  const view = async () => {
    await click('#co-tab');
    await click('[data-co-view=reviews]');
  };
  const shot = (label) => page.screenshot({ path: 'evidence/review-workflow/' + edition + '-' + label + '.png' });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('download', (d) => downloads.push(d));
  page.on('dialog', (d) => d.accept());
  try {
    await page.goto(service.link(edition));
    await $('#co-online').waitFor();
    await page.frameLocator('#game-frame').locator('#collect').waitFor();
    await click('[data-work=packages]');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('仅存草稿的场景');
    await $('#pkg-param-note').fill('原始参数');
    await $('#pkg-reviewer').fill('测试');
    const picture = await $('#pkg-replay-picture').getAttribute('src');
    await click(dialog + ' [value=draft]');
    await $('#pkg-drafts').waitFor();
    assert.equal(downloads.length, 0);
    assert.equal(reviews().length, 0);
    await page.reload();
    await $('#co-online').waitFor();
    await $('#file-input').setInputFiles('examples/approval-demo.html');
    await page.frameLocator('#game-frame').locator('#collect').waitFor();
    await click('[data-work=packages]');
    await click('#pkg-drafts');
    await action('继续编辑');
    await $(dialog).waitFor();
    assert.equal(await $('#pkg-scene-note').inputValue(), '仅存草稿的场景');
    assert.equal(await $('#pkg-replay-picture').getAttribute('src'), picture);
    await $('#pkg-scene-note').fill('编辑后自动保存');
    await page.keyboard.press('Escape');
    await $(dialog).waitFor({ state: 'hidden' });
    await click('#pkg-check');
    assert.equal(await $('#pkg-scene-note').inputValue(), '编辑后自动保存');
    await shot('restored');
    assert.equal(reviews().length, 0);
    const [download] = await Promise.all([page.waitForEvent('download'), click(dialog + ' [value=changes]')]);
    const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
    await $('#pkg-drafts').waitFor({ state: 'hidden' });
    await view();
    await group('submitted').getByText('查看记录').click();
    await $('#co-dialog').getByText('编辑后自动保存', { exact: true }).waitFor();
    const event = reviews()[0];
    assert.equal(event.readAt, null);
    await action('编辑未读');
    await $('#co-dialog [name=param_note]').fill('重新填写的参数意见');
    await action('保存修改');
    await group('submitted').getByText(/重新填写的参数意见/).waitFor();
    assert.equal(exported.param_note, '原始参数');
    assert.equal(reviews().length, 1);
    assert.equal(reviews()[0].revision, 1);
    assert.equal(reviews()[0].readAt, null);
    await click('[data-co-view=chat]');
    await click('.co-chip-view');
    assert.match(await $('#co-dialog-body').innerText(), /重新填写的参数意见/);
    await click('#co-close');

    await click(edition === 'lite' ? '#brush-button' : '[data-work=review]');
    await $('#note-text').fill('我的未提交批注');
    await click('#draft-note');
    if (edition === 'lite') await click('#close-note');
    await view();
    await group('draft').getByText('我的未提交批注').waitFor();
    assert.equal(reviews().length, 1);
    assert.equal(await $('#co-pending').textContent(), '1');
    await shot('draft');
    await group('draft').getByText('继续编辑').click();
    await $('#co-dialog [name=text]').fill('确认提交的批注');
    await action('提交批注');
    await group('submitted').getByText('确认提交的批注').waitFor();
    assert.equal(await group('draft').locator('[data-local-draft]').count(), 0);
    await group('submitted').locator('.co-card').filter({ hasText: '确认提交的批注' }).getByText('编辑').click();
    await $('#co-dialog [name=text]').fill('未读期间修改的批注');
    await action('保存修改');
    await group('submitted').getByText('未读期间修改的批注').waitFor();
    const report = await dispatchTool(service, 'wb_review_get', {
      reportId: event.id, expectedSha256: exported.html_sha256,
    });
    assert.equal(report.content.param_note, '重新填写的参数意见');
    await group('read').getByText(/重新填写的参数意见/).waitFor();
    assert.equal(await group('read').getByText('编辑').count(), 0);
    assert.equal(await group('submitted').locator('[data-event]').count(), 1);
    await shot('read');
    const note = reviews().find((e) => e.kind === 'review.annotation');
    await group('submitted').getByText('编辑').click();
    await $('#co-dialog [name=text]').fill('读写竞争时保留用户输入');
    await dispatchTool(service, 'wb_review_get', { reportId: note.id });
    await action('保存修改');
    await $('#co-dialog-error').getByText(/已读取/).waitFor();
    assert.equal(await $('#co-dialog [name=text]').inputValue(), '读写竞争时保留用户输入');
    assert.equal(service.store.review(note.id).payload.row.text, '未读期间修改的批注');
    await click('#co-close');
    await group('read').locator('[data-event]').nth(1).waitFor();
    assert.equal(await group('submitted').locator('[data-event]').count(), 0);
    assert.equal(downloads.length, 1);
    assert.deepEqual(errors, []);
    console.log(edition + ' draft restore, submit, editing, refreshed citation, read history, conflict passed');
  } catch (error) {
    await shot('failure');
    console.error(errors, await $('#co-dialog-error').textContent(), await $('#pkg-review-status').textContent());
    throw error;
  } finally {
    await ctx.close();
    await service.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  }
}
try {
  for (const edition of ['full', 'lite']) await run(edition);
} finally {
  await browser.close();
}
