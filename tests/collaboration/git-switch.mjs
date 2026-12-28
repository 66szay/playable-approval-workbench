// Real project bindings, files and repositories. Disconnect the test service
// while the editor stays open, then pair a fresh service with the same folder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { startService } from '../../companion/service.js';
import { projectBrowser } from './project-browser.mjs';

const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
const a = join(parent, '工程甲'), b = join(parent, '工程乙');
const errors = [], requests = [];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim();
const head = (cwd) => git(cwd, 'rev-parse', 'HEAD');
const manifest = (cwd) => JSON.parse(readFileSync(join(cwd, '.workbench/project.json'), 'utf8'));
const dialog = page.locator('#pj-dialog');
const toggle = dialog.locator('[data-pj=git-toggle]');
const gitUI = dialog.locator('.pj-git-status,.pj-git-link,.pj-git-commit,[data-pj^="git-"]');
let app;

async function start() {
  app = await startService({
    browser: true, port: 0, projectParents: [parent], dataDir, cli: { error: '本机验收' },
  });
  await page.goto(app.link());
  await page.waitForFunction(() => document.querySelector('#co-binding-name').textContent === '选择协同工程');
}

async function action(id) {
  await dialog.locator('[data-pj="' + id + '"]:visible').first().click();
  await page.waitForFunction(() => !document.querySelector('#pj-dialog[aria-busy]'));
  assert(!(await page.locator('#pj-message[data-error]').isVisible()), await page.locator('#pj-message').textContent());
}

async function open(root, create = false) {
  await bindPicker(create ? parent : root);
  await page.click(create ? '#project-new' : '#project-open');
  if (create) await page.fill('#pj-name', basename(root));
  await action(create ? 'create' : 'disk');
  await page.frameLocator('#game-frame').locator('.brand-mark').waitFor();
  await page.waitForFunction((path) => document.querySelector('#co-root').title === path, root);
  await page.click('#pj-switch');
  await dialog.locator('.pj-version').first().waitFor();
  if (!create) return;
  await dialog.locator('.pj-git-link').waitFor();
  assert.equal(resolve(git(root, 'rev-parse', '--show-toplevel')), root);
  assert.equal(manifest(root).versions[0].gitCommit, head(root));
}

async function save(title) {
  await action('preview');
  await dialog.waitFor({ state: 'hidden' });
  await page.click('#pj-save');
  await page.fill('#pj-version-title', title);
  await action('commit-version');
  await page.locator('#pj-base').filter({ hasText: title }).waitFor();
  await page.click('#pj-switch');
  await dialog.locator('.pj-version[aria-current]').filter({ hasText: title }).waitFor();
}

async function checkToggle(enabled) {
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), String(enabled));
  assert.equal(!!manifest(a).gitDisabled, !enabled);
}

try {
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  process.env.GIT_CONFIG_GLOBAL = join(parent, 'gitconfig');
  writeFileSync(process.env.GIT_CONFIG_GLOBAL,
    '[user]\n  name = Workbench Test\n  email = test@example.invalid\n[core]\n  autocrlf = false\n');
  page.setDefaultTimeout(60000);
  page.on('dialog', (box) => box.accept());
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/api/project/git'))
      requests.push(req.postDataJSON().id);
  });
  await page.route('https://**/*', (route) => route.abort());
  await start();
  await open(a, true);
  const first = head(a), id = manifest(a).id;
  await action('settings');
  await checkToggle(true);
  await action('git-toggle');
  await checkToggle(false);
  requests.length = 0;
  await action('versions');
  writeFileSync(join(a, 'a.js'), 'const a = 1;\n');
  await save('暂停期间留版');
  assert.equal(manifest(a).versions[1].gitCommit, undefined);
  assert.equal(head(a), first);
  await action('settings');
  await action('leave');

  await open(b, true);
  const second = head(b);
  writeFileSync(join(b, 'b.js'), 'const b = 2;\n');
  await action('settings');
  await action('git-changes');
  const listing = await dialog.locator('.pj-git-files').textContent();
  assert.match(listing, /b\.js/);
  assert.doesNotMatch(listing, /a\.js/);
  await action('versions');
  await save('乙工程本地提交');
  assert.notEqual(head(b), second);
  assert.equal(git(b, 'show', 'HEAD:b.js'), 'const b = 2;');
  assert.equal(manifest(b).versions[1].gitCommit, head(b));
  const savedB = head(b);
  await action('settings');
  await action('leave');

  await open(a);
  await action('settings');
  await checkToggle(false);
  assert(!requests.includes(id), 'paused project must not query Git, even when reopened');
  assert(requests.includes(manifest(b).id), 'project B must use its own binding');
  await action('git-toggle');
  await checkToggle(true);
  await action('versions');
  await action('git-refresh');
  assert.equal(head(a), first);
  assert.equal(manifest(a).versions[1].gitCommit, undefined);
  git(a, 'add', '--', 'a.js');
  git(a, 'commit', '-qm', '甲工程小提交');
  const external = head(a);
  await action('git-refresh');
  await dialog.locator('.pj-git-commit').filter({ hasText: '甲工程小提交' }).waitFor();
  await dialog.locator('.pj-version').first().click();
  await dialog.locator('.pj-git-link').waitFor();

  // Disconnect while the Git list and a linked version are both visible.
  await app.close();
  app = null;
  await page.waitForFunction(() => document.querySelector('#co-connection').textContent === '已离线');
  await gitUI.first().waitFor({ state: 'hidden' });
  requests.length = 0;
  await action('settings');
  assert.equal(await gitUI.count(), 0);
  await action('versions');
  await dialog.locator('.pj-version').last().click();
  writeFileSync(join(a, 'a.js'), 'const a = 3;\n');
  await save('断开期间留版');
  assert.equal(await gitUI.count(), 0);
  assert.equal(manifest(a).versions[2].gitCommit, undefined);
  assert.equal(head(a), external);
  assert.deepEqual(requests, []);

  await start();
  await open(a);
  await dialog.locator('.pj-git-commit').filter({ hasText: '甲工程小提交' }).waitFor();
  await action('git-refresh');
  assert.equal(head(a), external);
  assert.deepEqual(manifest(a).versions.map((v) => v.gitCommit), [first, undefined, undefined]);
  await save('恢复连接后留版');
  assert.equal(git(a, 'rev-parse', 'HEAD^'), external);
  assert.equal(git(a, 'show', 'HEAD:a.js'), 'const a = 3;');
  assert.deepEqual(manifest(a).versions.map((v) => v.gitCommit), [first, undefined, undefined, head(a)]);
  assert.equal(head(b), savedB);
  assert.deepEqual(errors, []);
  console.log('Project-scoped Git pause, switch, disconnect and reconnect passed');
} catch (e) {
  console.error(errors, await page.locator('#pj-message,#pj-state,#co-connection,.pj-git-status').allTextContents());
  throw e;
} finally {
  await app?.close();
  await close();
}
