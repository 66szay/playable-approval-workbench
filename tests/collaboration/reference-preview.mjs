// Exercise the real workbench and loopback service. No Codex account or external assets.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { referenceFixtures } from './reference-fixtures.mjs';

const out = 'evidence/reference-preview';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function pixels(canvas) {
  return canvas.evaluate((c) => {
    const gl = c.getContext('webgl2');
    const data = new Uint8Array(c.width * c.height * 4);
    gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
    return count;
  });
}

async function scenario(edition, files) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-preview-'));
  const service = await startService({ port: 0, dataDir, cli: { error: '离线验收' } });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [],
    requests = [],
    modelPixels = {};
  const $ = (s) => page.locator(s);
  const rows = $('#co-reference-list .co-reference-item');
  const viewer = $('#co-reference-viewer');
  const draft = '保留当前关卡进度，参考补给动效。';
  const snap = (name) => page.screenshot({ path: join(out, name + '-' + edition + '.png') });
  const entry = join(service.project.root, 'approval-demo.html');
  const original = readFileSync(entry);
  page.setDefaultTimeout(12500);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push(new URL(r.url()).pathname);
  });
  try {
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(service.link(edition));
    await $('#co-online').waitFor();
    const main = await $('#game-frame').elementHandle();
    const game = await main.contentFrame();
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').innerText(), '2');
    await $('#co-text').fill(draft);
    await game.evaluate(
      async (wav) => {
        window.clockTicks = 0;
        window.setInterval(() => window.clockTicks++, 20);
        window.bgm = new Audio('data:audio/wav;base64,' + wav);
        window.bgm.loop = window.bgm.muted = true;
        await window.bgm.play();
      },
      files.find((f) => f.name.endsWith('.wav')).buffer.toString('base64'),
    );
    const clock = () => game.evaluate(() => [performance.now(), window.clockTicks]);
    const open = async (ext) => {
      const row = rows.filter({ hasText: '.' + ext });
      await row.locator('.co-reference-preview').click();
      await viewer.waitFor();
    };
    const back = async (escape = false) => {
      if (escape) await page.keyboard.press('Escape');
      else await $('#co-reference-back').click();
      await viewer.waitFor({ state: 'hidden' });
      await $('#co-reference-library').waitFor();
      assert.equal(await viewer.locator('iframe,img,video,audio,canvas').count(), 0);
    };
    const checkMain = async (state) => {
      assert(await main.evaluate((el) => el === document.querySelector('#game-frame')));
      assert.equal(await main.contentFrame(), game);
      assert.equal(await game.locator('#score').innerText(), '2');
      assert.equal(await $('#status-dot').getAttribute('data-state'), state);
      assert.equal(await $('#co-text').inputValue(), draft);
      assert.deepEqual(readFileSync(entry), original);
    };
    await game.waitForFunction(() => window.clockTicks > 1);
    await $('#co-references').click();
    await $('#co-reference-library:not([inert])').waitFor();
    await $('#co-reference-files').setInputFiles(files);
    await rows.nth(files.length - 1).waitFor();
    const held = await clock();
    assert(await game.evaluate(() => window.bgm.paused));
    assert(!requests.includes('/api/references/file'));
    await rows.filter({ hasText: '.png' }).getByRole('checkbox').uncheck();
    await snap('list');
    await $('#co-reference-search').fill('独立');
    await open('html');
    const reference = viewer.frameLocator('iframe');
    await reference.locator('body[data-isolated=yes]').waitFor();
    assert.equal(await reference.locator('body').getAttribute('data-base'), 'https://archive.invalid/game/');
    assert.equal(await reference.locator('h1').innerText(), 'Café');
    assert.equal(await page.evaluate(() => document.body.dataset.leaked), undefined);
    await reference.locator('#plus').click();
    assert.equal(await reference.locator('#points').innerText(), '1');
    await reference.locator('body[data-running=yes]').waitFor();
    const initial = await viewer.locator('iframe').elementHandle();
    assert(await initial.evaluate((f) => f.clientWidth < f.clientHeight));
    await snap('html');
    await $('#co-reference-orientation').click();
    await page.waitForFunction((f) => f.clientWidth > f.clientHeight, initial);
    assert.equal(await reference.locator('#points').innerText(), '1');
    await snap('landscape');
    await $('#co-reference-restart').click();
    await reference.locator('#points').filter({ hasText: '0' }).waitFor();
    assert(await initial.evaluate((f) => !f.contentWindow && !f.isConnected));
    await initial.dispose();
    assert.equal(await page.evaluate(() => localStorage.getItem('demoScore')), null);
    await back();
    assert.equal(await $('#co-reference-search').inputValue(), '独立');
    assert.equal(await rows.count(), 1);
    await $('#co-reference-search').fill('');
    assert.equal(await rows.locator('input:checked').count(), files.length - 1);
    assert.deepEqual(await clock(), held);

    await open('png');
    assert.equal(
      await viewer.locator('img').evaluate(async (image) => {
        await image.decode();
        return image.naturalWidth;
      }),
      480,
    );
    await viewer.locator('img').click();
    await viewer.locator('[data-actual]').waitFor();
    await snap('image');
    await back(true);
    await open('jpg');
    await viewer.locator('p').filter({ hasText: '无法解码' }).waitFor();
    await back();

    // Close during a pending read. A late response must not bring back an
    // iframe, leave sound playing, or close the underlying selection dialog.
    const pending = Promise.withResolvers();
    const finish = Promise.withResolvers();
    await page.route(
      '**/api/references/file',
      async (route) => {
        pending.resolve();
        await finish.promise;
        await route.abort();
      },
      { times: 1 },
    );
    await open('wav');
    await pending.promise;
    await back();
    finish.resolve();

    for (const [ext, tag] of [
      ['wav', 'audio'],
      ['webm', 'video'],
    ]) {
      await open(ext);
      const media = await viewer.locator(tag).elementHandle();
      await media.evaluate(async (el) => {
        el.muted = true;
        el.loop = true;
        await el.play();
      });
      await page.waitForFunction((m) => m.currentTime > 0 && !m.paused && m.readyState >= 2, media);
      if (tag === 'video') assert.equal(await media.evaluate((el) => el.videoWidth), 480);
      await snap(tag);
      await back();
      assert(await media.evaluate((el) => el.paused && !el.isConnected));
      await media.dispose();
    }
    for (const ext of ['obj', 'glb', 'gltf', 'fbx', 'ply', 'stl', 'dae']) {
      const start = requests.length;
      await open(ext);
      const canvas = viewer.locator('canvas');
      await viewer.locator('[data-wire]').waitFor();
      const reads = requests.slice(start).filter((r) => r === '/api/references/file').length;
      assert.equal(reads, ext === 'gltf' ? 2 : 1);
      if (ext === 'glb' || ext === 'gltf') await viewer.locator('[data-play]').click();
      const count = await pixels(canvas);
      assert(count > 100, 'empty ' + ext);
      await snap(ext);
      await viewer.locator('[data-wire]').click();
      const wire = await pixels(canvas);
      assert(wire > 0 && wire !== count, 'wireframe ' + ext);
      modelPixels[ext] = { count, wire, reads };
      await back();
    }
    assert.deepEqual(await clock(), held);
    assert.equal(await rows.locator('input:checked').count(), files.length - 1);
    await $('#co-reference-apply').click();
    await $('#co-reference-draft').waitFor();
    await game.waitForFunction((n) => window.clockTicks > n && !window.bgm.paused, held[1]);
    const resumed = await clock();
    await checkMain('on');

    // Explicit user pause and a real drawing must survive a second round of previews.
    await $('#brush-button').click();
    await $('#status-dot[data-state=paused]').waitFor();
    const layer = $('#brush-layer');
    await layer.waitFor();
    const { x, y, width, height } = await layer.boundingBox();
    await page.mouse.move(x + width * 0.25, y + height * 0.48);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.73, y + height * 0.44, { steps: 8 });
    await page.mouse.up();
    await $('#brush-save:enabled').waitFor();
    // Let the brush finish its scheduled last segment before comparing pixels.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    if (edition === 'lite') {
      await $('#note-text').fill('保留画笔批注');
      await $('#brush-save').click();
      await $('#close-note').click();
      await $('#co-pending').waitFor();
    }
    const ink = () => layer.evaluate((c) => c.toDataURL());
    const before = await ink(),
      paused = await clock();
    await $('#co-references').click();
    await open('html');
    await reference.locator('#plus').click();
    await back();
    await $('#co-close').click();
    await $('#co-dialog').waitFor({ state: 'hidden' });
    await checkMain('paused');
    assert.deepEqual(await clock(), paused);
    assert.equal(await ink(), before);
    if (edition === 'lite') assert.equal(await $('#co-pending').innerText(), '1');
    assert(await $('#co-reference-draft').isVisible());
    await snap('retained');
    await $('#pause-button').click();
    await $('#status-dot[data-state=on]').waitFor();
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').innerText(), '4');
    assert(!requests.some((s) => s === '/api/chat/send' || s.startsWith('/api/chat/upload/')));
    assert.deepEqual(errors, []);
    return {
      edition,
      originalScore: 2,
      continuedScore: 4,
      clock: { held, resumed, paused },
      modelPixels,
      errors,
    };
  } catch (e) {
    console.error(edition, errors, await viewer.allTextContents());
    await snap('error');
    throw e;
  } finally {
    await page.close();
    await service.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  const files = await referenceFixtures(browser),
    results = [];
  for (const edition of ['full', 'lite']) {
    results.push(await scenario(edition, files));
    console.log(edition, 'isolated reference previews passed');
  }
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
