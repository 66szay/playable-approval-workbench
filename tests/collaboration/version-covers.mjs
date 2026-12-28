// Exercise the real directory binding and the offline cover renderer. All files,
// browser permissions and service caches live under projectBrowser's temporary root.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';
import { addVersion, project, thumbnailLimit, validate } from '../../src/projects/model.js';
import { projectBrowser } from './project-browser.mjs';

const outFlag = process.argv.indexOf('--out');
const out = outFlag > 0 && process.argv[outFlag + 1];
if (out) mkdirSync(out, { recursive: true });
const entry = `<!doctype html><style>body{background:#154696;color:white}</style>
  <button id="counter" onclick="this.textContent=Number(this.textContent)+1">0</button>`;

// A near-black lead-in with one bright pixel used to pass the thumbnail test.
// After loading, the saved originals and the private draft have distinct colors.
function history(color) {
  return `<!doctype html><style>body{margin:0;background:#111216}canvas{display:block;width:100vw;height:100vh}</style>
    <canvas width="180" height="320"></canvas><script>
    parent.postMessage('version-cover-fixture','*');
    const g=document.querySelector('canvas').getContext('2d');
    g.fillStyle='white'; g.fillRect(1,1,1,1);
    setTimeout(()=>{
      g.fillStyle='${color}'; g.fillRect(0,0,180,320);
      g.fillStyle='#ffc440'; g.fillRect(36,80,108,160);
    },800);
    </script>`;
}

async function seed(page, root) {
  const files = join(root, '.workbench', 'objects');
  mkdirSync(files, { recursive: true });
  const save = (html) => {
    const sha256 = sha(html);
    writeFileSync(join(files, sha256), html);
    return { sha256, size: Buffer.byteLength(html) };
  };
  const doc = project({ name: '版本封面回归', engine: 'html' });
  const add = (title, html, kind = 'script') => {
    const version = addVersion(doc, { title, kind, parentId: doc.versions.at(-1)?.id }, [
      { name: 'index.html', paths: ['index.html'], ...save(html) },
    ]);
    return version.packages[0];
  };
  const starter = add('初始版本', readFileSync('distribution/blank-project.html'), 'starter');
  const missing = add('未打开的版本', history('#12884e'));
  const dark = add('已缓存黑图的版本', history('#d23125'));
  const active = add('当前版本', entry);
  doc.drafts.push({ packageId: missing.id, at: doc.updatedAt, ...save(history('#dd0099')) });
  const { black, blue } = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 108;
    c.height = 192;
    const g = c.getContext('2d');
    g.fillStyle = '#111216';
    g.fillRect(0, 0, 108, 192);
    g.fillStyle = '#23242a';
    g.fillRect(0, 188, 108, 4);
    const black = c.toDataURL('image/jpeg');
    g.fillStyle = '#154696';
    g.fillRect(0, 0, 108, 192);
    g.fillStyle = 'white';
    g.fillRect(12, 12, 48, 36);
    return { black, blue: c.toDataURL('image/jpeg') };
  });
  doc.thumbnails = { [starter.sha256]: black, [dark.sha256]: black, [active.sha256]: blue };
  const manifest = join(root, '.workbench', 'project.json');
  writeFileSync(manifest, JSON.stringify(validate(doc)));
  writeFileSync(join(root, 'index.html'), entry);
  return { doc, manifest, missing, dark, active };
}

async function checkPixels(image, color) {
  await image.waitFor({ state: 'visible', timeout: 40000 });
  const result = await image.evaluate(async (img) => {
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 64, 64);
    const data = g.getImageData(0, 0, 64, 64).data;
    const counts = { green: 0, red: 0, gold: 0 };
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], green = data[i + 1], b = data[i + 2];
      if (r < 50 && green > 100 && b < 110) counts.green++;
      if (r > 170 && green < 90 && b < 80) counts.red++;
      if (r > 205 && green > 155 && b < 105) counts.gold++;
    }
    return { counts, edge: Math.max(img.naturalWidth, img.naturalHeight), length: img.src.length };
  });
  assert(result.edge <= 192 && result.length <= thumbnailLimit);
  assert(result.counts[color] > 2200 && result.counts.gold > 800, JSON.stringify({ color, result }));
}

async function scenario(edition) {
  const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
  const root = join(parent, '版本封面回归');
  const errors = [], requests = [], responses = [];
  let app;
  try {
    const { doc, manifest, missing, dark, active } = await seed(page, root);
    const before = readFileSync(manifest);
    app = await startService({
      port: 0, dataDir, browser: true, projectParents: [parent], cli: { error: '离线验收' },
    });
    const isCover = (request) => new URL(request.url()).pathname === '/api/project/thumbnail';
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (isCover(request) && request.method() !== 'OPTIONS')
        requests.push({ method: request.method(), body: request.postDataJSON() });
    });
    page.on('response', (response) => {
      if (isCover(response) && response.request().method() === 'POST')
        responses.push({
          status: response.status(),
          mime: response.headers()['content-type'],
          cache: response.headers()['x-project-cache'],
        });
    });
    await page.setViewportSize({ width: 1440, height: 1080 });
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(app.link(edition));
    await page.waitForFunction(() => document.getElementById('co-binding-name').textContent === '选择协同工程');
    await bindPicker(root);
    await page.click('#project-open');
    await page.click('#pj-dialog [data-pj=disk]');
    await page.waitForFunction((root) => document.getElementById('co-root').title === root, root);
    const frame = await page.locator('#game-frame').elementHandle();
    const game = await frame.contentFrame();
    await game.locator('#counter').click();
    assert.equal(await game.locator('#counter').textContent(), '1');
    await page.evaluate(() => {
      window.historyMessages = 0;
      window.addEventListener('message', (e) => {
        if (e.data === 'version-cover-fixture') window.historyMessages++;
      });
    });
    assert.equal(requests.length, 0, 'requested a hidden version before opening the list');
    const card = (item) => page.locator('.pj-thumbnail:has(img[data-pj-hash="' + item.sha256 + '"])');
    await page.click('#pj-switch');
    await card(active).locator('img').waitFor();
    assert.equal(await card(active).locator('img').getAttribute('src'), doc.thumbnails[active.sha256]);
    await card(missing).locator('.pj-thumbnail-fallback').waitFor();
    await checkPixels(card(missing).locator('img'), 'green');
    await checkPixels(card(dark).locator('img'), 'red');
    await page.locator('.pj-version').first().locator('.pj-starter .pj-thumbnail-fallback').waitFor();
    assert.equal(await page.locator('.pj-starter img').isVisible(), false);
    assert.deepEqual(requests.map((r) => r.body.hash).sort(), [missing.sha256, dark.sha256].sort());
    for (const { method, body } of requests) {
      assert.equal(method, 'POST');
      assert.deepEqual(body, { id: doc.id, hash: body.hash });
    }
    assert.equal(responses.length, 2);
    for (const { status, mime, cache } of responses) {
      assert.equal(status, 200);
      assert.match(mime, /^image\/(jpeg|webp)/);
      assert.equal(cache, 'miss');
    }
    if (out) await page.screenshot({ path: join(out, 'covers-' + edition + '.png') });
    await page.click('#pj-close');
    // Reopening may reuse decoded cards or fetch the service cache. It must
    // never re-render a warm object or fall back to the old black JPEG.
    await page.click('#pj-switch');
    await checkPixels(card(missing).locator('img'), 'green');
    await checkPixels(card(dark).locator('img'), 'red');
    for (const { cache } of responses.slice(2)) assert.equal(cache, 'hit');
    await page.click('#pj-close');
    await page.locator('#pj-dialog').waitFor({ state: 'hidden' });
    assert.equal(await frame.contentFrame(), game);
    assert.equal(await game.locator('#counter').textContent(), '1');
    await game.locator('#counter').click();
    assert.equal(await game.locator('#counter').textContent(), '2');
    assert.equal(await page.evaluate(() => window.historyMessages), 0, 'history ran in the workbench');
    assert.deepEqual(readFileSync(manifest), before, 'changed the project, active package or drafts');
    const draft = doc.drafts[0].sha256;
    assert.equal(sha(readFileSync(join(root, '.workbench', 'objects', draft))), draft);
    assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), entry);
    assert.deepEqual(errors, []);
    console.log(edition, 'passed bound project covers, black frame replacement, draft and preview isolation');
  } catch (error) {
    console.error(edition, errors, requests, responses, await page.locator('#pj-message').allTextContents());
    if (out) await page.screenshot({ path: join(out, 'error-' + edition + '.png') });
    throw error;
  } finally {
    await app?.close();
    await close();
  }
}

for (const edition of ['full', 'lite']) await scenario(edition);
