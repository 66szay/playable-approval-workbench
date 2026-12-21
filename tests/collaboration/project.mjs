// Project versioning, approvals, channels and the collaboration service share
// the same preview in both editions. No model or remote upload is used here.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { dispatchTool } from '../../companion/mcp.js';
import { sha } from '../../companion/common.js';

const output = 'evidence/collaboration';
mkdirSync(output, { recursive: true });
const demo = readFileSync('examples/approval-demo.html');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function scenario(edition) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-project-'));
  const app = await startService({ port: 0, dataDir, cli: { error: 'test fixture' } });
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    serviceWorkers: 'block',
  });
  const p = await ctx.newPage();
  const errors = [],
    uploads = [];
  p.setDefaultTimeout(13000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => d.accept());
  await ctx.route('https://**/*', (route) => {
    if (route.request().method() === 'POST') uploads.push('unexpected POST');
    return route.abort();
  });
  const $ = (selector) => p.locator(selector);
  const click = (selector) => $(selector).click();
  const pj = async (id) => {
    await $('[data-pj="' + id + '"]:visible')
      .first()
      .click();
    await p.waitForFunction(() => !document.getElementById('pj-dialog').hasAttribute('aria-busy'));
  };
  try {
    await p.addInitScript(() => {
      window.showDirectoryPicker = () => navigator.storage.getDirectory();
    });
    await p.goto(app.link(edition));
    await p.waitForFunction(() => document.getElementById('co-root').textContent.includes('1 包'));
    await click('#project-menu');
    await pj('convert');
    await $('#pj-name').fill('协同回归 · ' + edition);
    await pj('create');
    await $('#game-frame').waitFor();
    await click('[data-work=packages]');
    await click('#ch-open');
    await $('#ch-dialog').waitFor();
    await click('#ch-close');
    await click('#pkg-check');
    await $('#pkg-scene-note').fill('点击领取，保留布局。');
    await $('#pkg-param-note').fill('请调整领取积分');
    await $('#pkg-reviewer').fill('离线联调');
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      click('#pkg-approval [value=changes]'),
    ]);
    const report = JSON.parse(readFileSync(await download.path(), 'utf8').replace(/^\uFEFF/, ''));
    assert.equal(report.html_sha256, sha(demo));
    await click('#co-tab');
    await click('#co-sync');
    await p.waitForFunction(() => Number(document.getElementById('co-record-count').textContent) >= 1);
    const snapshot = await dispatchTool(app, 'wb_context_get', {});
    const reviews = app.store.list({ kinds: ['review.changes'] }).events;
    assert.equal(reviews.length, 1);
    const record = await dispatchTool(app, 'wb_review_get', {
      reportId: reviews[0].id,
      expectedSha256: report.html_sha256,
    });
    assert.equal(record.bound, true);
    assert.equal(record.content.param_note, report.param_note);
    assert.equal(snapshot.snapshot.packages[0].hash, report.html_sha256);
    await click('[data-co-view=reviews]');
    await $('#co-records').getByText('请调整领取积分', { exact: false }).first().waitFor();
    await p.screenshot({ path: join(output, 'project-' + edition + '.png') });
    await click('#pj-switch');
    await pj('activity');
    await p.waitForFunction(
      () => document.getElementById('pj-page').textContent.includes('请调整领取积分'),
      null,
      { timeout: 5500 },
    );
    assert.deepEqual(uploads, []);
    assert.deepEqual(errors, []);
    return {
      edition,
      project: true,
      approvalSha256: report.html_sha256,
      recordBound: true,
      remotePosts: uploads.length,
    };
  } catch (e) {
    await p.screenshot({ path: join(output, 'project-error.png') });
    throw e;
  } finally {
    await ctx.close();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}
try {
  const checks = [];
  for (const edition of ['full', 'lite']) checks.push(await scenario(edition));
  writeFileSync(join(output, 'projects.json'), JSON.stringify(checks, null, 2));
  console.log(checks);
} finally {
  await browser.close();
}
