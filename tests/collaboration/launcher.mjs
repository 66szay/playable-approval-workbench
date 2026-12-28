// Exercise both file: launchers without installing a protocol or opening the
// user's default browser. Navigation is intercepted before Windows handles it.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { launchOptions } from '../../companion/browser-protocol.js';
import { startService } from '../../companion/service.js';

const out = resolve('evidence/html-launch');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const endpoint = 'http://127.0.0.1:43127/launcher/status';
const account = process.argv.includes('--local-codex');
const files = resolve(process.env.WB_TEST_HTML || 'distribution');

async function check(edition) {
  const lite = edition === 'lite';
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-browser-start-'));
  const context = await browser.newContext({ viewport: { width: 1360, height: 870 } });
  const errors = [];
  let server, marker;
  try {
    context.on('weberror', (e) => errors.push(e.error().message));
    context.setDefaultTimeout(12000);
    await context.route('**/api/chat/send', (r) => {
      errors.push('unexpected turn');
      return r.abort();
    });
    const page = await context.newPage();
    await page.route('http://127.0.0.1:43127/**', (r) => {
      errors.push('unexpected request to the real service port');
      return r.abort();
    });
    const requests = [];
    page.on('request', (req) => {
      if (req.url().startsWith('http://127.0.0.1')) requests.push(req.url());
    });
    await page.route(endpoint, async (r) => {
      if (marker) return r.fulfill({
        json: marker,
        headers: { 'Access-Control-Allow-Origin': 'null' },
      });
      if (!server) return r.abort('connectionrefused');
      // A free port keeps these tests independent of the user's real service.
      const res = await r.fetch({ url: server.origin + '/launcher/status', headers: { Origin: 'null' } });
      return r.fulfill({ response: res });
    });
    await context.addInitScript(() => {
      window.openRequests = [];
      window.navigation.addEventListener('navigate', (e) => {
        if (!e.destination.url.startsWith('playable-workbench:')) return;
        e.preventDefault();
        window.openRequests.push(e.destination.url);
      });
    });
    const file = pathToFileURL(join(files, 'playable-workbench' + (lite ? '-lite' : '') + '.html')).href;
    await page.goto(file);
    const home = page.locator('.pj-home .co-local');
    const phase = (expected) => page.locator('.pj-home .co-local[data-phase="' + expected + '"]').waitFor();
    await phase('offline');
    assert.deepEqual(requests, [endpoint]);
    assert.deepEqual(await page.evaluate(() => window.openRequests), []);
    assert.equal(await home.locator('.co-local-open').textContent(), '一键启动');
    await page.screenshot({ path: join(out, edition + '-offline.png') });
    await home.locator('.co-local-help').click();
    assert.match(await page.locator('#co-dialog-body').innerText(), /启用一键启动\.cmd/);
    await page.locator('#co-close').click();
    const controls = home.locator(':is(.co-local-stop, .co-local-restart):enabled:visible');
    marker = { service: 'unrelated', url: 'https://example.org' };
    await home.locator('.co-local-check').click();
    await phase('occupied');
    assert.equal(await controls.count(), 0);
    await page.keyboard.press('Control+Alt+x');
    await page.keyboard.press('Control+Alt+r');
    assert.deepEqual(await page.evaluate(() => window.openRequests), []);
    marker = { service: 'playable-workbench', protocol: 1 };
    await home.locator('.co-local-check').click();
    await phase('legacy');
    assert.equal(await controls.count(), 2);
    await home.locator('.co-local-stop').click();
    await page.waitForFunction(() => window.openRequests.length === 1);
    assert.equal(await page.evaluate(() => window.openRequests.shift()), 'playable-workbench://stop/service');
    marker = null;
    await phase('offline');
    await home.locator('.co-local-open').click();
    await phase('starting');
    await page.waitForFunction(() => window.openRequests.length === 1);
    const [uri] = await page.evaluate(() => window.openRequests);
    assert.match(uri, /^playable-workbench:\/\/connect\/[a-f0-9]{64}$/);
    const opts = launchOptions(['protocol', uri], { dataDir });
    assert(!opts.includes('--open'));
    assert.equal(opts[opts.indexOf('--challenge') + 1], uri.split('/').pop());
    assert(opts.includes('--browser'));
    server = await startService({
      port: 0, dataDir, browser: true,
      ...(account ? {} : { cli: { error: 'fixture without Codex' } }),
    });
    await home.locator('.co-local-open').click();
    await phase('running');
    await home.locator('.co-local-check').click();
    await phase('running');
    assert.equal(await controls.count(), 2);
    await page.setViewportSize({ width: 390, height: 846 });
    await page.screenshot({ path: join(out, edition + '-mobile.png') });
    assert(await home.evaluate((e) => e.scrollWidth <= e.clientWidth));
    await page.setViewportSize({ width: 1360, height: 870 });
    await page.screenshot({ path: join(out, edition + '-ready.png') });
    await page.locator('[data-pj=empty]').click();
    await page.locator('#co-tab').click();
    const panel = page.locator('#co-offline .co-local');
    assert.equal(await panel.locator('.co-local-open').innerText(), '连接协同');
    assert.deepEqual(await page.evaluate(() => window.openRequests), [uri]);
    assert.equal(page.url(), file);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('workbench.v2.session')), null);
    assert(requests.every((url) => url === endpoint));
    const paired = await context.newPage();
    await paired.goto(server.link(edition));
    await paired.waitForFunction(() => document.getElementById('co-binding-name').textContent === '选择协同工程');
    await paired.locator('#project-new').waitFor();
    assert.equal(new URL(paired.url()).hash, '');
    assert.equal(new URL(paired.url()).pathname, lite ? '/lite' : '/');
    assert.equal(await paired.locator('#game-frame').count(), 0);
    assert.equal(await paired.locator('#co-root').textContent(), '');
    assert.equal(server.store.get('snapshot', null), null);
    await paired.locator('[data-pj=empty]').click();
    await paired.locator('#co-tab').click();
    await paired.locator('#co-binding').waitFor();
    assert.equal(await paired.locator('#co-online').isVisible(), false);
    await paired.keyboard.press('Control+Alt+x');
    await paired.keyboard.press('Control+Alt+r');
    assert.deepEqual(await paired.evaluate(() => window.openRequests), []);
    assert.equal(await paired.locator('#co-binding-name').textContent(), '选择协同工程');
    assert.equal(server.chat.status, 'offline');
    if (account) {
      await server.chat.connect();
      assert.equal(server.chat.status, 'connected');
      assert.equal(server.chat.threadId, null);
    }
    await paired.screenshot({ path: join(out, edition + '-paired.png') });
    await paired.close();
    const models = server.chat.models.length;
    await server.close();
    server = null;
    await panel.locator('.co-local-check').click();
    await page.locator('#co-offline .co-local[data-phase=offline]').waitFor();
    assert.deepEqual(errors, []);
    console.log(edition, 'passed · offline, collision, legacy stop, in-place launcher, HTTP isolation · models', models);
  } finally {
    await context.close();
    await server?.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 });
  }
}
try {
  for (const edition of ['full', 'lite']) await check(edition);
} finally {
  await browser.close();
}
