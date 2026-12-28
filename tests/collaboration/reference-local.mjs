// Open the actual file:// editions with no companion, pairing or network.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectBrowser } from './project-browser.mjs';
import { referenceFixtures } from './reference-fixtures.mjs';

const out = 'evidence/reference-local';
mkdirSync(out, { recursive: true });

async function scenario(edition) {
  const { page, ctx, parent, bindPicker, close } = await projectBrowser();
  const file = 'playable-workbench' + (edition === 'lite' ? '-lite' : '') + '.html';
  const entry = pathToFileURL(resolve(process.env.WB_TEST_HTML || 'distribution', file)).href;
  const errors = [];
  const $ = (s) => page.locator(s);
  const rows = $('#co-reference-list .co-reference-item');
  const row = (name) => rows.filter({ hasText: name });
  const ready = () => $('#co-reference-library:not([inert])').waitFor();
  const upload = async (files) => {
    await $('#co-reference-files').setInputFiles(files);
    await ready();
    assert.equal(await $('#co-dialog-error').isVisible(), false, await $('#co-dialog-error').textContent());
  };
  const open = async (count) => {
    await $('#co-references').click();
    await ready();
    assert.equal(await rows.count(), count);
    assert.equal(await $('#co-dialog .co-local:visible, #co-reference-connect:visible').count(), 0);
    assert.equal(await rows.getByRole('checkbox').count(), 0);
    assert.equal(await $('#co-dialog').getByRole('button', { name: /引用到对话/ }).count(), 0);
  };
  const dismiss = () => $('#co-close').click();
  const remove = async (name) => {
    page.once('dialog', (dialog) => dialog.accept());
    await row(name).locator('.co-reference-remove').click();
    await row(name).waitFor({ state: 'detached' });
  };
  const back = () => $('#co-reference-back').click();
  const preview = (name) => row(name).locator('.co-reference-preview').click();
  const main = page.frameLocator('#game-frame').locator('.brand-mark');
  const download = async (file) => {
    const [saved] = await Promise.all([
      page.waitForEvent('download'),
      row(file.name).getByRole('button', { name: /下载原件/ }).click(),
    ]);
    assert.equal(saved.suggestedFilename(), file.name);
    assert.deepEqual(readFileSync(await saved.path()), file.buffer);
  };
  const reopen = async () => {
    await page.reload();
    // Headless Chromium drops directory grants on reload. Simulate granting
    // access to the parent again without replacing the stored child handles.
    await bindPicker();
    await open(1);
    await row('首页作品.html').waitFor();
    await dismiss();
    await $('#pj-recent [data-pj=resume]').first().click();
    await main.waitFor();
  };
  try {
    const fixtures = await referenceFixtures(ctx);
    const files = fixtures.filter((f) => /\.(html|png|webm|bin|gltf)$/.test(f.name));
    const game = files.find((f) => f.name.endsWith('.html'));
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route(/^https?:/, (route) => {
      const url = new URL(route.request().url());
      // The app performs an independent status probe on startup/focus.
      if (url.pathname.startsWith('/api/')) errors.push(url.pathname);
      return route.abort();
    });
    await page.routeWebSocket(/.*/, (socket) => {
      errors.push(socket.url());
      return socket.close();
    });
    await page.addInitScript(() => {
      window.navigation.addEventListener('navigate', (event) => {
        if (event.destination.url.startsWith('playable-workbench:')) {
          event.preventDefault();
          throw Error('Unexpected launcher request');
        }
      });
    });
    await page.goto(entry);
    await open(0);
    await upload({ ...game, name: '首页作品.html' });
    await dismiss();
    await page.reload();
    await open(1);
    await row('首页作品.html').waitFor();
    await dismiss();

    const name = '离线参考测试';
    await bindPicker();
    await $('#project-new').click();
    await $('#pj-name').fill(name);
    await $('[data-pj=create]:visible').click();
    await main.evaluate((mark) => { mark.textContent = '主试玩进度'; });
    const pane = await $('body').getAttribute('data-workspace');
    await open(0);
    const project = join(parent, name);
    const saved = join(project, '.workbench', 'references');
    assert.equal(await $('#co-reference-directory').textContent(), name + '/.workbench/references');
    assert(!existsSync(saved), 'opening an empty library should not change the project');
    await upload([...files, { ...game, name: '重复.html' }]);
    assert.deepEqual(readFileSync(join(saved, game.name)), game.buffer);
    assert.equal(await rows.count(), files.length);
    assert.equal(await rows.getByRole('checkbox').count(), 0);
    assert.equal(await $('#co-dialog').getByRole('button', { name: /引用到对话/ }).count(), 0);
    for (const ext of ['.html', '.png', '.webm', '.gltf']) {
      const img = row(ext).locator('.co-reference-cover img');
      await img.waitFor();
      await img.evaluate((node) => node.decode());
    }
    await page.screenshot({ path: join(out, edition + '.png') });
    await $('#co-reference-filters [data-filter=image]').click();
    assert.equal(await rows.count(), 1);
    await preview('.png');
    const image = $('#co-reference-viewer img');
    await image.evaluate((node) => node.decode());
    assert.equal(await image.evaluate((node) => node.naturalWidth), 480);
    await back();
    await $('#co-reference-filters [data-filter=all]').click();
    await $('#co-reference-search').fill('独立');
    assert.equal(await rows.count(), 1);
    await preview(game.name);
    const frame = page.frameLocator('#co-reference-viewer iframe');
    await frame.locator('body[data-isolated=yes]').waitFor();
    assert.equal(await frame.locator('h1').innerText(), 'Café');
    await $('#co-reference-viewer').evaluate((dialog) =>
      Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished)),
    );
    await frame.locator('#plus').click();
    assert.equal(await frame.locator('#points').innerText(), '1');
    await $('#co-reference-restart').click();
    await frame.locator('#points').filter({ hasText: '0' }).waitFor();
    await back();
    assert.equal(await $('#co-reference-search').inputValue(), '独立');
    await download(game);
    await dismiss();
    assert.equal(await main.textContent(), '主试玩进度');
    assert.equal(await $('body').getAttribute('data-workspace'), pane);

    // Pick an actual directory and ensure removing an index entry leaves
    // the exported original intact, including after reverting the destination.
    const custom = join(parent, '素材');
    mkdirSync(custom);
    await bindPicker(custom);
    await open(files.length);
    await $('#co-reference-pick').click();
    await $('#co-reference-reset').waitFor();
    await ready();
    const extra = { ...game, name: '另存.html' };
    await upload(extra);
    const original = readdirSync(custom, { recursive: true }).find((p) => p.endsWith(extra.name));
    assert(original);
    const destination = await $('#co-reference-directory').textContent();
    await dismiss();
    await reopen();
    await open(files.length + 1);
    assert.equal(await $('#co-reference-directory').textContent(), destination);
    await preview(extra.name);
    assert.equal(await frame.locator('h1').innerText(), 'Café');
    await back();
    await $('#co-reference-reset').click();
    await $('#co-reference-reset').waitFor({ state: 'hidden' });
    await ready();
    await download(extra);
    await remove(extra.name);
    assert.deepEqual(readFileSync(join(custom, original)), extra.buffer);
    await remove(game.name);
    assert.deepEqual(readFileSync(join(saved, game.name)), game.buffer);
    await dismiss();
    await reopen();
    await open(files.length - 1);
    assert.equal(await row(game.name).count(), 0);
    await preview('.png');
    await $('#co-reference-viewer img').evaluate((node) => node.decode());
    await back();
    await dismiss();
    // Existing source references must be picked up without the browser index.
    const docs = join(project, 'docs', '参考');
    mkdirSync(docs, {recursive:true});
    writeFileSync(join(docs, '已有作品.html'), game.buffer);
    writeFileSync(join(project, 'docs', '验收报告.html'), game.buffer);
    await open(files.length);
    assert.equal(await $('#co-reference-directory').textContent(), name + '/docs/参考');
    assert.equal(await row('验收报告').count(), 0);
    await row('已有作品.html').locator('.co-reference-cover img').waitFor();
    await page.evaluate(() => {
      window.startFolders = [];
      for (const key of ['showOpenFilePicker', 'showDirectoryPicker']) {
        window[key] = async ({ startIn }) => {
          window.startFolders.push(startIn?.name);
          throw new DOMException('cancel', 'AbortError');
        };
      }
    });
    await $('#co-reference-upload').click();
    await ready();
    await $('#co-reference-pick').click();
    await ready();
    assert.deepEqual(await page.evaluate(() => window.startFolders), ['参考', '参考']);
    await upload({ name: '新文件.txt', mimeType: 'text/plain', buffer: Buffer.from('example') });
    assert.equal(readFileSync(join(docs, '新文件.txt'), 'utf8'), 'example');
    await dismiss();
    assert.deepEqual(errors, []);
    console.log(edition, 'offline references passed');
  } finally {
    await close();
  }
}

for (const edition of ['full', 'lite']) await scenario(edition);
