// Exercise the shipped file:// workbench with an empty profile, no project and no companion.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectBrowser } from './project-browser.mjs';

const out = 'evidence/reference-html-local';
const file = (name, html) => ({ name, mimeType: 'text/html', buffer: Buffer.from(html) });
// Measure after the browser has applied the fixed iframe viewport.
const report = (name) =>
  'setTimeout(() => parent.postMessage({coverTest:"' + name + '",width:innerWidth,height:innerHeight},"*"), 60);';

// A DOM-only game with a deliberately misleading, brightly coloured loading screen.
const dom = file('雨林.html', `<!doctype html><meta charset="utf-8">
<style>
  body{margin:0;height:100vh;display:grid;place-content:center;justify-items:center;
    background:#d4169e;color:white;font:bold 24px sans-serif;gap:20px}
  button{background:#ffc440;color:#483904;border:0;border-radius:15px;padding:16px 30px;font:inherit}
</style><body>Loading… 25%<script>
  ${report('dom')}
  try { parent.document.body.dataset.coverEscaped = 'yes'; } catch {}
  try { localStorage.setItem('reference-cover-test', 'changed'); } catch {}
  fetch('https://reference.invalid/cover-test').catch(() => {});
  setTimeout(() => {
    document.body.style.background = '#12884e';
    document.body.innerHTML = '<div>雨林寻宝</div><button>收集金币</button><output>0</output>';
  }, 800);
</script>`);

const canvas = '<!doctype html><body style="margin:0"><canvas width="288" height="512"></canvas><script>';
const flat = file('海边.HTM', canvas + report('flat') + `
  const g = document.querySelector('canvas').getContext('2d');
  g.fillStyle = '#184bd2';
  g.fillRect(0, 0, 288, 512);
  g.fillStyle = '#fc8139';
  g.fillRect(48, 112, 192, 288);
</script>`);

// No animation loop or redraw. Reading only at the eventual timer callback loses these pixels.
const gl = file('水晶.html', canvas + report('gl') + `
  const g = document.querySelector('canvas').getContext('webgl', {preserveDrawingBuffer:false});
  if (!g) throw Error('WebGL unavailable');
  g.clearColor(.05, .76, .81, 1);
  g.clear(g.COLOR_BUFFER_BIT);
  g.enable(g.SCISSOR_TEST);
  g.scissor(48, 112, 192, 288);
  g.clearColor(.72, .18, .78, 1);
  g.clear(g.COLOR_BUFFER_BIT);
</script>`);

// The first imported card ends up below the fold. It must run only when brought into view.
const slow = file('等待加载.html', '<!doctype html><div id="loading">Loading…</div><script>' +
  report('slow') + '</script>');
const spacers = Array.from({ length: 16 }, (_, index) => ({
  name: '资料-' + index + '.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('fixture ' + index),
}));

async function checkPixels(image, palette) {
  await image.waitFor({ timeout: 40000 });
  const result = await image.evaluate(async (img, palette) => {
    await img.decode();
    const blob = await (await fetch(img.src)).blob();
    const canvas = document.createElement('canvas');
    canvas.width = 72;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, 72, 128);
    const pixels = ctx.getImageData(0, 0, 72, 128).data;
    const counts = palette.map((color) => {
      let matches = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (color.every((value, channel) => Math.abs(pixels[i + channel] - value) < 24)) matches++;
      return matches;
    });
    return { width: img.naturalWidth, height: img.naturalHeight, type: blob.type, size: blob.size, counts };
  }, palette);
  assert.equal(result.width, 288);
  assert.equal(result.height, 512);
  assert.equal(result.type, 'image/jpeg');
  assert(result.size > 0 && result.size <= 262144);
  assert(result.counts[0] > 4000 && result.counts[1] > 180, JSON.stringify(result));
  if (palette.length === 3) assert.equal(result.counts[2], 0, 'the loading screen must not become a cover');
  return result.counts;
}

async function scenario(edition) {
  const { page, ctx, close } = await projectBrowser();
  const entry = 'playable-workbench' + (edition === 'lite' ? '-lite' : '') + '.html';
  const errors = [];
  const frames = page.locator('iframe[data-reference-cover]');
  const rows = page.locator('#co-reference-list .co-reference-item');
  const image = (asset) => rows.filter({ hasText: asset.name }).locator('.co-reference-cover img[src]');
  const ready = () => page.locator('#co-reference-library:not([inert])').waitFor();
  async function open() {
    await page.click('#co-references');
    await ready();
    assert.equal(await page.locator('#co-dialog .co-local:visible, #co-reference-apply:visible').count(), 0);
  }
  const stats = () => page.evaluate(() => window.coverStats);
  try {
    await ctx.setOffline(true);
    await ctx.route(/^https?:/, (route) => {
      const url = new URL(route.request().url());
      // Only the host's ordinary startup/focus probe is expected to reach the network layer.
      if (url.hostname !== '127.0.0.1' || url.pathname !== '/launcher/status') errors.push(url.href);
      return route.abort();
    });
    await ctx.routeWebSocket(/.*/, (ws) => {
      errors.push(ws.url());
      return ws.close();
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript(() => {
      if (window.top !== window) return;
      const selector = 'iframe[data-reference-cover]';
      const stats = (window.coverStats = { started: 0, peak: 0, probes: [] });
      new MutationObserver((changes) => {
        for (const change of changes)
          for (const node of change.addedNodes) if (node.matches?.(selector)) stats.started++;
        stats.peak = Math.max(stats.peak, document.querySelectorAll(selector).length);
      }).observe(document, { subtree: true, childList: true });
      window.addEventListener('message', ({ data, origin }) => {
        if (data?.coverTest) stats.probes.push({ ...data, origin });
      });
    });
    await page.goto(pathToFileURL(resolve(process.env.WB_TEST_HTML || 'distribution', entry)).href);
    await open();
    assert.equal(await rows.count(), 0);
    await page.setInputFiles('#co-reference-files', [slow, ...spacers, gl, flat, dom]);
    await ready();
    assert.equal(await page.locator('#co-dialog-error').isVisible(), false);
    const counts = await Promise.all([
      checkPixels(image(dom), [[18, 136, 78], [255, 196, 64], [212, 22, 158]]),
      checkPixels(image(flat), [[24, 75, 210], [252, 129, 57]]),
      checkPixels(image(gl), [[13, 194, 207], [184, 46, 199]]),
    ]);
    await frames.waitFor({ state: 'detached' });
    const cold = await stats();
    assert.equal(cold.peak, 1);
    assert.deepEqual(cold.probes.map((p) => p.coverTest).sort(), ['dom', 'flat', 'gl']);
    for (const probe of cold.probes) {
      assert.equal(probe.origin, 'null');
      assert.deepEqual([probe.width, probe.height], [288, 512]);
    }
    assert.equal(await page.evaluate(() => document.body.dataset.coverEscaped), undefined);
    assert.equal(await page.evaluate(() => localStorage.getItem('reference-cover-test')), null);
    await page.screenshot({ path: join(out, edition + '.png') });
    await page.click('#co-close');
    await open();
    for (const asset of [dom, flat, gl]) await image(asset).waitFor();
    assert.deepEqual(await stats(), cold, 'reopening the library must reuse completed covers');

    // Cancel a live render twice, once through filtering and once by dismissing the library.
    await page.fill('#co-reference-search', '等待加载');
    await frames.waitFor({ state: 'attached' });
    assert.equal(await frames.getAttribute('sandbox'), 'allow-scripts');
    await page.waitForFunction(() => window.coverStats.probes.some((p) => p.coverTest === 'slow'));
    await page.click('#co-reference-filters [data-filter=image]');
    await frames.waitFor({ state: 'detached', timeout: 2500 });
    await page.click('#co-reference-filters [data-filter=html]');
    await frames.waitFor({ state: 'attached' });
    await page.click('#co-close');
    await frames.waitFor({ state: 'detached', timeout: 2500 });
    const finished = await stats();
    await page.waitForTimeout(350);
    assert.deepEqual(await stats(), finished);
    assert.equal(finished.peak, 1);
    await page.reload();
    await open();
    for (const asset of [dom, flat, gl]) await image(asset).waitFor();
    assert.equal((await stats()).started, 0, 'a cached cover must not relaunch the game after reload');
    assert.deepEqual(errors, []);
    console.log(edition, 'local HTML covers passed', { counts, started: finished.started });
  } catch (error) {
    console.error(edition, errors, await stats(), await page.locator('#co-dialog-error').allTextContents());
    await page.screenshot({ path: join(out, edition + '-error.png') });
    throw error;
  } finally {
    await close();
  }
}

mkdirSync(out, { recursive: true });
for (const edition of ['full', 'lite']) await scenario(edition);
