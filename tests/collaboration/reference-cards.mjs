// Cold and warm caches with real local files, a real renderer and no Codex account.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startService } from '../../companion/service.js';
import { listReferences, uploadReference } from '../../companion/references.js';
import { referenceFixtures } from './reference-fixtures.mjs';

const out = 'evidence/reference-cards';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const names = {
  html: '林地寻宝.html',
  image: '界面.png',
  video: '进度动画.webm',
  model: '三角形.glb',
  audio: '音效.wav',
  other: '关卡.json',
  archive: '美术.zip',
  font: '数字.fnt',
};
const extra = 64;
const coverKinds = ['image', 'video', 'model', 'html'];

async function fixtures() {
  const assets = await referenceFixtures(browser);
  const page = await browser.newPage();
  const icons = await page.evaluate((count) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const g = canvas.getContext('2d');
    return Array.from({ length: count + 1 }, (_, i) => {
      g.fillStyle = 'hsl(' + i * 43 + ' 60% 37%)';
      g.fillRect(0, 0, 160, 160);
      g.fillStyle = 'white';
      g.font = 'bold 50px sans-serif';
      g.textAlign = 'center';
      g.fillText(i ? String(i) : 'GO', 80, 98);
      return canvas.toDataURL().split(',')[1];
    });
  }, extra);
  await page.close();
  // Magenta is the loading screen. Only the delayed green and gold scene is a valid cover.
  const html =
    '<!doctype html><meta charset="utf-8"><style>' +
    'body{margin:0;display:grid;place-content:center;justify-items:center;gap:20px;' +
    'height:100vh;background:#d4169e;color:white;font:bold 24px sans-serif}' +
    'button{background:#ffc440;color:#483904;border:0;border-radius:15px;padding:14px 26px;font:inherit}' +
    '</style><body>Loading… 25%<script>setTimeout(()=>{' +
    'document.body.style.background="#12884e";' +
    'document.body.innerHTML="<div>林地寻宝</div><button>收集金币</button><output>0</output>";' +
    'document.querySelector("button").onclick=()=>document.querySelector("output").value="10";' +
    '},800)</script>';
  return [
    { name: names.html, buffer: Buffer.from(html) },
    { name: names.image, buffer: Buffer.from(icons.shift(), 'base64') },
    ...[names.video, names.model, names.audio].map((name) => assets.find((a) => a.name === name)),
    { name: names.other, buffer: Buffer.from('{"stage":2}') },
    { name: names.archive, buffer: Buffer.concat([Buffer.from([80, 75, 5, 6]), Buffer.alloc(18)]) },
    { name: names.font, buffer: Buffer.from('info face="Score" size=18\nchars count=0') },
    ...icons.map((image, i) => ({
      name: '关卡图标-' + (i + 1) + '.png',
      buffer: Buffer.from(image, 'base64'),
    })),
  ];
}

async function colors(image, kind) {
  return image.evaluate(async (img, kind) => {
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 100;
    c.height = 80;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 100, 80);
    const data = g.getImageData(0, 0, 100, 80).data;
    const expected = {
      image: (r, g, b) => Math.abs(r - 151) < 15 && Math.abs(g - 38) < 15 && Math.abs(b - 38) < 15,
      video: (r, g, b) => Math.abs(r - 22) < 16 && Math.abs(g - 57) < 16 && Math.abs(b - 70) < 16,
      html: (r, g, b) => g > 95 && g > r * 2 && g > b * 1.35,
      model: (r, g, b) => r > 125 && r > g * 1.5 && r > b * 1.2,
    }[kind];
    let match = 0,
      gold = 0,
      magenta = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i],
        b = data[i + 2],
        green = data[i + 1];
      if (r > 180 && green > 140 && b < 110) gold++;
      if (r > 160 && green < 75 && b > 115) magenta++;
      if (expected(r, green, b)) match++;
    }
    return { width: img.naturalWidth, height: img.naturalHeight, match, gold, magenta };
  }, kind);
}

async function scenario(edition, files) {
  const dataDir = mkdtempSync(join(tmpdir(), 'wb-ref-cards-'));
  const service = await startService({ port: 0, dataDir, cli: { error: '离线验收' } });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  const $ = (s) => page.locator(s);
  const rows = $('#co-reference-list .co-reference-item');
  const row = (name) => rows.filter({ hasText: name });
  const image = (name) => row(name).locator('.co-reference-cover img[src]');
  const list = $('#co-reference-list');
  const search = $('#co-reference-search');
  const filter = (kind) => $('#co-reference-filters [data-filter="' + kind + '"]').click();
  const snap = (key) => page.screenshot({ path: join(out, key + '-' + edition + '.png') });
  const ids = new Map(),
    errors = [],
    calls = [],
    results = [],
    summary = { edition, size: files.length, covers: {}, sent: 0 };
  const thumb = '/api/references/thumbnail',
    original = '/api/references/file';
  const requestPath = (url) => new URL(url).pathname;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    const path = requestPath(r.url());
    if (path === '/api/chat/send') summary.sent++;
    if (path === thumb || path === original)
      calls.push({ path, name: ids.get(r.postDataJSON().id), method: r.method() });
  });
  page.on('response', (r) => {
    if (requestPath(r.url()) !== thumb) return;
    const headers = r.headers();
    results.push({
      name: ids.get(r.request().postDataJSON().id),
      status: r.status(),
      cache: headers['x-reference-cache'],
      mime: headers['content-type'],
      bytes: Number(headers['content-length']),
    });
  });
  const ready = async (name) => {
    await image(name).waitFor({ timeout: 40000 });
    await image(name).evaluate((el) => el.decode());
  };
  const open = async () => {
    await $('#co-references').click();
    await $('#co-reference-library:not([inert])').waitFor();
    await rows.first().waitFor();
  };
  const quiet = async () => {
    await $('#co-dialog').waitFor({ state: 'hidden' });
    const before = calls.length;
    await page.waitForTimeout(400);
    assert.equal(calls.length, before, 'a closed library must not enqueue more thumbnails');
  };
  try {
    // Seed before navigation, leaving both caches cold. Upload interactions are covered separately.
    const { destination } = listReferences(service.store);
    for (const f of files.toReversed()) {
      const { item } = uploadReference(service.store, f.name, f.buffer, destination);
      ids.set(item.id, f.name);
    }
    assert.equal(ids.size, files.length);
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(service.link(edition));
    await $('#co-online').waitFor();
    const frame = await $('#game-frame').elementHandle();
    const game = await frame.contentFrame();
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').innerText(), '2');
    await $('#co-text').fill('参考已选作品');
    const params = $('[data-work=params]');
    await params.click();
    await $('#pj-resource-tools #co-references').waitFor();
    await snap('toolbar');
    assert.equal(calls.length, 0);
    const start = performance.now();
    await open();
    summary.firstCardMs = Math.round(performance.now() - start);
    const held = await game.evaluate(() => performance.now());
    summary.mounted = await rows.count();
    assert(summary.mounted < files.length, 'initial rendering should be batched');
    assert.match(await $('#co-reference-count').innerText(), new RegExp(String(files.length)));
    await ready(names.html);
    summary.firstHtmlMs = Math.round(performance.now() - start);
    const visible = await list.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      return [...el.querySelectorAll('.co-reference-cover[data-file]')]
        .filter((card) => {
          const rect = card.getBoundingClientRect();
          return rect.bottom >= bounds.top && rect.top <= bounds.bottom;
        })
        .map((card) => card.dataset.file);
    });
    summary.visibleCovers = visible.length;
    const visibleFiles = new Set(visible.map((id) => ids.get(id)));
    await Promise.all([...visibleFiles].map(ready));
    summary.allVisibleMs = Math.round(performance.now() - start);
    summary.initialRequests = calls.length;
    assert.equal(calls.length, visible.length);
    assert(
      calls.every((call) => visibleFiles.has(call.name)),
      'requested an offscreen thumbnail',
    );
    assert(calls.length > 0 && calls.length < files.length / 2);
    assert(!calls.some((c) => c.name === files.at(-1).name));
    for (const [kind, name] of Object.entries(names)) {
      assert.equal(await row(name).getAttribute('data-kind'), kind);
      if (!coverKinds.includes(kind)) continue;
      await row(name).scrollIntoViewIfNeeded();
      await ready(name);
      const cover = await colors(image(name), kind);
      const response = results.find((r) => r.name === name);
      summary.covers[kind] = { ...cover, ...response };
      assert.equal(response?.status, 200, name);
      assert.equal(response.cache, 'miss', name);
      assert.match(response.mime, /^image\/(jpeg|webp)/);
      assert(response.bytes > 0 && response.bytes < 256 * 1024);
      assert(Math.max(cover.width, cover.height) <= 512);
      assert(cover.match > (kind === 'model' ? 30 : 1200), JSON.stringify({ kind, ...cover }));
      if (kind === 'html') assert(cover.magenta < 100 && cover.gold > 35, 'captured the loader');
    }
    await snap('cards');
    await row(names.html).getByRole('checkbox').check();
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await rows.nth(files.length - 1).waitFor();
    await rows.last().scrollIntoViewIfNeeded();
    await ready(files.at(-1).name);
    summary.afterScroll = await rows.count();
    assert(calls.some((c) => c.name === files.at(-1).name));
    assert(
      calls.every((c) => c.path === thumb && c.method === 'POST' && /\.(png|glb|webm|html)$/.test(c.name)),
    );
    for (const [kind, name] of Object.entries(names)) {
      await filter(kind);
      await row(name).waitFor();
      assert.equal(
        await rows.evaluateAll((cards, kind) => cards.every((c) => c.dataset.kind === kind), kind),
        true,
      );
      if (kind !== 'image') assert.equal(await rows.count(), 1);
      if (kind === 'image') {
        await search.fill('界面');
        await rows.nth(1).waitFor({ state: 'detached' });
        assert.equal(await rows.count(), 1);
        await row(name).getByRole('checkbox').check();
        await ready(name);
        await snap('filtered');
        await search.fill('');
      }
    }
    await filter('all');
    await row(names.html).waitFor();
    assert.equal(await rows.locator('input:checked').count(), 2);
    await ready(names.html);
    await row(names.html).locator('.co-reference-preview').click();
    const ref = page.frameLocator('#co-reference-viewer iframe');
    await ref.getByRole('button', { name: '收集金币' }).click();
    assert.equal(await ref.locator('output').innerText(), '10');
    await snap('interactive');
    await $('#co-reference-back').click();
    assert.equal(await rows.locator('input:checked').count(), 2);
    assert.equal(await game.evaluate(() => performance.now()), held);
    assert.equal(calls.filter((c) => c.path === original).length, 1);
    await $('#co-reference-apply').click();
    await quiet();
    await $('#co-reference-draft').waitFor();
    assert.equal(await $('#co-tab').getAttribute('aria-pressed'), 'true');
    assert.equal(await $('#co-text').inputValue(), '参考已选作品');
    assert.equal(summary.sent, 0);
    await snap('draft');
    assert.equal(await frame.contentFrame(), game);
    assert.equal(await game.locator('#score').innerText(), '2');
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').innerText(), '4');
    summary.originalReads = calls.filter((c) => c.path === original).length;
    summary.filters = Object.keys(names);
    // Reload to discard the DOM, object URLs and in-page memory before checking the service cache.
    const mark = results.length,
      before = calls.length;
    await page.reload();
    await $('#co-online').waitFor();
    await params.click();
    assert.equal(calls.length, before);
    const warm = performance.now();
    await open();
    await ready(names.html);
    summary.cachedHtmlMs = Math.round(performance.now() - warm);
    for (const cover of Object.values(summary.covers)) {
      await row(cover.name).scrollIntoViewIfNeeded();
      await ready(cover.name);
      const cached = results.slice(mark).find((r) => r.name === cover.name);
      assert.equal(cached?.cache, 'hit', cover.name);
      assert.equal(cached.bytes, cover.bytes);
      cover.reopened = cached.cache;
    }
    await $('#co-close').click();
    await quiet();
    assert.equal(await params.getAttribute('aria-pressed'), 'true');
    assert.equal(summary.sent, 0);
    assert.deepEqual(errors, []);
    return { ...summary, errors };
  } catch (e) {
    console.error(
      edition,
      summary,
      results.slice(-10),
      errors,
      await $('#co-dialog-error').allTextContents(),
    );
    await snap('error');
    throw e;
  } finally {
    await page.close();
    await service.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

try {
  const files = await fixtures(),
    results = [];
  for (const edition of ['full', 'lite']) {
    results.push(await scenario(edition, files));
    console.log(results.at(-1));
  }
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
