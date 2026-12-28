// Open an offline project in the paired page. A controlled native chooser
// supplies an incorrect directory first, then the exact one opened in Chrome.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startService } from '../../companion/service.js';
import { projectBrowser } from './project-browser.mjs';

const out = 'evidence/project-binding';
mkdirSync(out, { recursive: true });
const checks = [];
for (const edition of ['full', 'lite']) {
  const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
  const name = '空工程 · 本机目录';
  const root = join(parent, name);
  const note = '离线记录的第一条需求';
  const file = 'playable-workbench' + (edition === 'lite' ? '-lite' : '') + '.html';
  const errors = [], opened = [];
  const click = (selector) => page.locator(selector).click();
  const action = (id) => click('[data-pj="' + id + '"]:visible');
  const waitReady = () => page.frameLocator('#game-frame').locator('.brand-mark').waitFor();
  const leave = async () => {
    await click('#pj-switch');
    // The toolbar has its own settings button while project edits are flushing.
    const dialog = page.locator('#pj-dialog[open]:not([aria-busy])');
    await dialog.locator('#pj-nav [data-pj=settings]').click();
    await dialog.locator('[data-pj=leave]').click();
    await page.locator('#project-open').waitFor();
  };
  const clean = () => assert(!readdirSync(join(root, '.workbench')).some((f) => f.startsWith('bind-')));
  let app, picks = 0;
  try {
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(pathToFileURL(resolve(process.env.WB_TEST_HTML || 'distribution', file)).href);
    await bindPicker();
    await click('#project-new');
    await page.fill('#pj-name', name);
    await action('create');
    await waitReady();
    if (edition === 'lite') await click('#brush-button');
    await page.fill('#note-text', note);
    await click('#add-note');
    if (edition === 'lite') await click('#close-note');
    await leave();
    const doc = JSON.parse(readFileSync(join(root, '.workbench/project.json'), 'utf8'));
    assert(doc.records.some((r) => r.kind === 'session' && r.label === note));
    app = await startService({
      port: 0, dataDir, browser: true, projectParents: [],
      pickProject: () => ++picks === 1 ? parent : root,
      openFolder: (folder) => { opened.push(folder); },
      cli: { version: 'fixture' },
    });
    await page.goto(app.link(edition));
    await page.waitForFunction(() => document.getElementById('co-binding-name').textContent === '选择协同工程');
    await bindPicker(root);
    await click('#project-open');
    await action('disk');
    await waitReady();
    await page.waitForFunction(() => !document.getElementById('co-bind').hidden);
    clean();
    assert.equal(picks, 0);
    // Both entry points must reject picking a different directory.
    if (edition === 'full') {
      await click('#co-tab');
      await click('#co-bind');
    } else await click('#pj-open-folder');
    await page.waitForFunction(() => document.getElementById('co-binding-help').textContent.includes('不一致'));
    clean();
    assert.equal(await page.locator('#co-online').evaluate((element) => element.hidden), true);
    assert.deepEqual(opened, []);
    assert.equal(app.store.get('snapshot', null), null);
    // One click should both confirm the correct root and open it without
    // returning to the collaboration panel or clicking the folder icon twice.
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/project/open-folder') && r.request().method() === 'POST'),
      click('#pj-open-folder'),
    ]);
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(opened, [root]);
    await click('#co-tab');
    await page.locator('#co-develop').waitFor();
    await click('[data-co-view=reviews]');
    await page.locator('#co-records').getByText(note, { exact: false }).waitFor();
    await leave();
    await action('resume');
    await waitReady();
    await click('#co-tab');
    await page.locator('#co-develop').waitFor();
    await click('[data-co-view=reviews]');
    await page.locator('#co-records').getByText(note, { exact: false }).waitFor();
    assert.equal(await page.locator('#co-root').getAttribute('title'), root);
    assert.equal(await page.locator('#co-record-count').textContent(), '1');
    assert.equal(picks, 2);
    assert.deepEqual(errors, []);
    assert.equal(app.store.get('snapshot', null), null);
    clean();
    // An explicit local restart may resume the same authorized directory once.
    await leave();
    const port = Number(new URL(app.origin).port);
    await app.close();
    app = await startService({
      port, dataDir, browser: true, resume: root, cli: { version: 'fixture' },
      openFolder: (folder) => { opened.push(folder); },
    });
    // Leave the original tab alive so Chromium's grant is still valid.
    const paired = await page.context().newPage();
    await paired.goto(app.link(edition));
    await paired.locator('#co-develop').waitFor({ timeout: 12000 });
    assert.equal(await paired.locator('#co-root').getAttribute('title'), root);
    assert.equal(await paired.locator('#co-record-count').textContent(), '1');
    assert.deepEqual(opened, [root]);
    clean();
    checks.push({
      edition, wrongFolderBlocked: true, confirmedAndOpened: true, offlineNoteCount: 1,
      reopenedWithoutPicker: true, restart: true,
    });
  } catch (e) {
    console.error(errors, await page.locator('#co-binding-help').textContent(), await page.locator('#pj-message').textContent());
    await page.screenshot({ path: join(out, 'reopen-failure.png') });
    throw e;
  } finally {
    await app?.close();
    await close();
  }
}
writeFileSync(join(out, 'reopen.json'), JSON.stringify(checks, null, 2));
console.log(checks);
