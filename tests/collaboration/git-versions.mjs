// Both editions use real directory handles and Git in projectBrowser's disposable project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { sha } from '../../companion/common.js';
import { startService } from '../../companion/service.js';
import { projectBrowser } from './project-browser.mjs';

const demo = readFileSync('examples/approval-demo.html', 'utf8').replaceAll('\r\n', '\n');
const small = '修正 <img> & 提示文案';
const title = '单次奖励调整到 11 分';
const offline = process.argv.includes('--offline');

async function scenario(edition) {
  const { page, parent, dataDir, bindPicker, close } = await projectBrowser();
  const name = '版本联动 ' + edition;
  const root = join(parent, name);
  const source = join(root, 'src', 'reward.js');
  const entry = join(root, 'index.html');
  const errors = [];
  const gitRequests = [];
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const head = () => git('rev-parse', 'HEAD');
  const count = () => Number(git('rev-list', '--count', 'HEAD'));
  const manifest = () => JSON.parse(readFileSync(join(root, '.workbench/project.json'), 'utf8'));
  const find = (selector) => page.locator(selector);
  const game = page.frameLocator('#game-frame');
  const commits = find('.pj-git-commit');
  const cards = find('.pj-version');
  const action = async (id) => {
    await find('#pj-dialog [data-pj="' + id + '"]:visible').first().click();
    await page.waitForFunction(() => !document.querySelector('#pj-dialog[aria-busy]'));
  };
  async function version(number) {
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      try {
        const { versions } = manifest();
        if (versions.length > number)
          assert.fail('duplicate preview version ' + JSON.stringify(versions.map((v) => [v.title, v.gitCommit])));
        const v = versions[number - 1];
        if (v && (offline || v.gitCommit)) return v;
      } catch (error) {
        // Chromium briefly holds an exclusive file handle on Windows during replacement.
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      }
      await delay(150);
    }
    assert.fail((offline ? 'missing local version ' : 'missing Git link on version ') + number);
  }
  async function preview(v) {
    await find('.pj-version[data-value="' + v.id + '"]').click();
    await find('.pj-git-link[title="' + v.gitCommit + '"]').waitFor();
    await action('preview');
    await find('#pj-dialog').waitFor({ state: 'hidden' });
  }
  let app;
  async function visit(folder) {
    if (offline) {
      const file = 'playable-workbench' + (edition === 'lite' ? '-lite' : '') + '.html';
      await page.goto(pathToFileURL(resolve('distribution', file)).href);
    } else {
      await page.goto(app.link(edition));
      await page.waitForFunction(() => document.getElementById('co-binding-name').textContent === '选择协同工程');
    }
    await bindPicker(folder);
  }
  async function offlineScenario() {
    const index = join(root, '.git/index');
    const noGit = async () => {
      const doc = manifest();
      assert(!Object.hasOwn(doc, 'gitPending'));
      assert(doc.versions.every((v) => !Object.hasOwn(v, 'gitCommit') && v.kind !== 'git'));
      assert.equal(await find('.pj-git-status,.pj-git-link,.pj-git-commit,[data-pj^="git-"]').count(), 0);
      assert.deepEqual(await page.evaluate(() => window.gitAccess), []);
      assert.deepEqual(gitRequests, []);
      assert.deepEqual(errors, []);
    };
    await version(1);
    assert(!existsSync(join(root, '.git')), 'offline creation must leave the folder outside Git');
    await page.click('#pj-switch');
    await cards.first().waitFor();
    await noGit();
    await action('settings');
    await noGit();
    await action('versions');
    await action('preview');

    // An existing repository must not turn an ordinary save into a Git operation.
    git('init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src'));
    writeFileSync(source, 'base\n');
    git('add', '--', 'src/reward.js', 'index.html');
    git('commit', '-qm', small);
    writeFileSync(source, 'staged\n');
    git('add', '--', 'src/reward.js');
    writeFileSync(source, 'worktree\n');
    const before = head(), staged = readFileSync(index);
    writeFileSync(entry, demo);
    const detected = await version(2);
    assert.equal(detected.kind, 'detected');
    assert.equal(detected.packages[0].sha256, sha(demo));
    await game.locator('#collect').waitFor();
    await page.click('[data-work=params]');
    const points = find('[data-path="reward.points"] input[type=number]').first();
    await points.fill('11');
    await points.press('Tab');
    await find('#pj-state').filter({ hasText: '草稿已暂存' }).waitFor();
    const draft = manifest().drafts[0].sha256;
    await page.click('#pj-save');
    await page.fill('#pj-version-title', title);
    await action('commit-version');
    await find('#pj-base').filter({ hasText: title }).waitFor();
    const edited = await version(3);
    assert.equal(edited.packages[0].sha256, draft);
    assert.equal(edited.parentId, detected.id);
    assert.equal(manifest().drafts.length, 0);
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').textContent(), '11');
    await page.click('#pj-switch');
    await cards.first().waitFor();
    assert.equal(await cards.count(), 3);
    assert(!(await find('#pj-page').textContent()).includes(small));
    await noGit();
    assert.equal(head(), before);
    assert.deepEqual(readFileSync(index), staged);
    assert.equal(readFileSync(source, 'utf8'), 'worktree\n');

    // Only the last file on disk may be picked up on reopen. Do not replay Git history.
    await action('settings');
    await noGit();
    await action('leave');
    await noGit();
    await page.goto('about:blank');
    for (const label of ['首次更新', '再次更新']) {
      writeFileSync(entry, demo + '\n<!-- ' + label + ' -->');
      git('commit', '--only', '-qm', label, '--', 'index.html');
    }
    const latest = head(), after = readFileSync(index);
    await visit(root);
    await page.click('#project-open');
    await action('disk');
    const reopened = await version(4);
    assert.equal(reopened.kind, 'detected');
    assert.equal(reopened.packages[0].sha256, sha(readFileSync(entry)));
    await game.locator('#collect').waitFor();
    await page.click('#pj-switch');
    await cards.first().waitFor();
    assert.equal(await cards.count(), 4);
    await noGit();
    assert.equal(head(), latest);
    assert.deepEqual(readFileSync(index), after);
    assert.equal(readFileSync(source, 'utf8'), 'worktree\n');
    console.log(edition, 'offline create, auto-detect, save and reopen without Git passed');
  }
  try {
    // A fresh identity and settings for this test process, never the developer's global config.
    for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
    process.env.GIT_CONFIG_GLOBAL = join(parent, 'gitconfig');
    writeFileSync(
      process.env.GIT_CONFIG_GLOBAL,
      '[user]\n  name = Workbench Test\n  email = test@example.invalid\n[core]\n  autocrlf = false\n',
    );
    if (offline) {
      await page.context().setOffline(true);
      page.on('request', (request) => {
        if (request.url().includes('/api/project/git')) gitRequests.push(request.url());
      });
      // Reading the log or probing .git can leave HEAD and index unchanged.
      // Instrument the actual directory handles so those reads fail this test too.
      await page.addInitScript(() => {
        if (window !== window.top || location.protocol !== 'file:') return;
        window.gitAccess = [];
        const proto = FileSystemDirectoryHandle.prototype;
        for (const method of ['getDirectoryHandle', 'getFileHandle', 'removeEntry', 'values', 'keys', 'entries']) {
          const original = proto[method];
          proto[method] = function (...args) {
            if (this.name === '.git' || args[0] === '.git') window.gitAccess.push(method);
            return original.apply(this, args);
          };
        }
      });
    } else app = await startService({
      port: 0, browser: true, dataDir, projectParents: [parent], cli: { error: '离线验收' },
    });
    page.setDefaultTimeout(60000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    await page.route('https://**/*', (route) => route.abort());
    await visit(parent);
    await page.click('#project-new');
    await page.fill('#pj-name', name);
    await action('create');
    assert(!(await find('#pj-message[data-error]').isVisible()), await find('#pj-message').textContent());
    await game.locator('.brand-mark').waitFor();
    if (offline) return await offlineScenario();
    await page.waitForFunction((root) => document.getElementById('co-root').title === root, root);
    const initial = await version(1);
    assert.equal(resolve(git('rev-parse', '--show-toplevel')), root);
    assert.equal(initial.gitCommit, head());
    assert.equal(count(), 1);
    await page.click('#pj-switch');
    await find('.pj-git-link[title="' + initial.gitCommit + '"]').waitFor();

    // The history stays open. This commit has no playable and must not change the selected package.
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(source, 'export const reward = 2;\n');
    git('add', '--', 'src/reward.js');
    git('commit', '-m', small, '-m', '提交正文不能出现在小提交行中');
    const smallHash = head();
    await commits.filter({ hasText: small }).waitFor();
    assert.deepEqual(await commits.allTextContents(), [small]);
    assert.equal(await commits.locator('*').count(), 0);
    assert.equal(await cards.count(), 1);
    assert.equal(manifest().current, initial.packages[0].id);
    assert.equal(manifest().versions.length, 1);
    for (const query of ['提示文案', smallHash.slice(0, 12)]) {
      await page.fill('#pj-query', query);
      assert(await commits.isVisible());
      assert(!(await cards.isVisible()));
    }
    await page.fill('#pj-query', '');
    await action('star-filter');
    assert(!(await commits.isVisible()));
    await action('star-filter');

    // External preview and local directory scan must agree on a single version and commit.
    writeFileSync(entry, demo);
    git('add', '--', 'index.html');
    git('commit', '-m', '加入积分玩法');
    const external = head();
    const build = await version(2);
    assert.equal(build.gitCommit, external);
    assert.equal(build.parentId, initial.id);
    assert.equal(build.packages[0].sha256, sha(demo));
    await preview(build);
    assert.equal(count(), 3);
    await game.locator('#collect').waitFor();
    await page.click('[data-work=params]');
    const points = find('[data-path="reward.points"] input[type=number]').first();
    await points.fill('11');
    await points.press('Tab');
    await find('#pj-state').filter({ hasText: '草稿已暂存' }).waitFor();
    const draft = manifest().drafts[0].sha256;
    assert.equal(head(), external);

    // Never consume a developer's staged changes, or advance the manifest on a failed save.
    writeFileSync(source, 'export const reward = 11;\n');
    git('add', '--', 'src/reward.js');
    const staged = git('write-tree');
    await page.click('#pj-save');
    await page.fill('#pj-version-title', title);
    await action('commit-version');
    await find('#pj-message').filter({ hasText: '暂存区' }).waitFor();
    assert.equal(head(), external);
    assert.equal(git('write-tree'), staged);
    assert.equal(manifest().versions.length, 2);
    assert.equal(manifest().drafts[0].sha256, draft);

    // After unstaging, retrying the same save must take the pending source changes with it.
    git('restore', '--staged', '--', 'src/reward.js');
    writeFileSync(join(root, '.env.local'), 'TEST_CONFIG=local\n');
    writeFileSync(join(root, 'src', 'bonus.js'), 'export const bonus = 1;\n');
    await action('commit-version');
    await find('#pj-base').filter({ hasText: title }).waitFor();
    const edited = await version(3);
    assert.equal(edited.gitCommit, head());
    assert.equal(git('rev-parse', 'HEAD^'), external);
    assert.equal(git('show', 'HEAD:src/reward.js'), 'export const reward = 11;');
    assert.equal(git('show', 'HEAD:src/bonus.js'), 'export const bonus = 1;');
    assert.equal(git('status', '--porcelain', '--', 'src'), '');
    assert.equal(git('ls-files', '--', '.workbench', '.env.local'), '');
    assert.equal(edited.packages[0].sha256, draft);
    assert.equal(manifest().drafts.length, 0);
    await game.locator('#collect').click();
    assert.equal(await game.locator('#score').textContent(), '11');
    await page.click('#pj-switch');
    await action('git-refresh');
    assert.deepEqual(await commits.allTextContents(), [small]);
    assert.equal(await cards.count(), 3);
    await preview(initial);
    await game.locator('.brand-mark').waitFor();
    await page.click('#pj-switch');
    await preview(edited);
    await game.locator('#collect').waitFor();
    assert.equal(head(), edited.gitCommit);
    assert.equal(count(), 4);

    // A generated preview, with no preceding Git commit, follows the opposite path.
    const generated = demo + '\n<!-- 新构建 -->';
    writeFileSync(entry, generated);
    const detected = await version(4);
    assert.equal(detected.gitCommit, head());
    assert.equal(git('rev-parse', 'HEAD^'), edited.gitCommit);
    assert.equal(detected.packages[0].sha256, sha(generated));
    assert.equal(git('show', 'HEAD:index.html'), generated.trim());
    await find('#pj-update').waitFor();
    assert((await find('#pj-base').textContent()).includes(title), 'reviewer must stay on the open game');
    await page.click('#pj-switch');
    await action('git-refresh');
    assert.equal(await cards.count(), 4);
    assert.deepEqual(await commits.allTextContents(), [small]);
    assert.equal(count(), 5);

    // A closed page cannot see either build. Reopen from disk after both external commits.
    await action('settings');
    await action('leave');
    await page.goto('about:blank');
    const missed = [];
    for (const label of ['首次更新', '再次更新']) {
      const content = demo + '\n<!-- ' + label + ' -->';
      writeFileSync(entry, content);
      git('add', '--', 'index.html');
      git('commit', '-m', label);
      missed.push([head(), sha(content)]);
    }
    assert.equal(manifest().versions.length, 4);
    await visit(root);
    await page.click('#project-open');
    await action('disk');
    await version(6);
    const restored = manifest().versions.slice(4);
    assert.deepEqual(restored.map((v) => [v.gitCommit, v.packages[0].sha256]), missed);
    for (const [, digest] of missed)
      assert.equal(sha(readFileSync(join(root, '.workbench', 'objects', digest))), digest);
    assert(!(await find('#pj-message[data-error]').isVisible()), await find('#pj-message').textContent());
    await game.locator('#collect').waitFor();
    await page.click('#pj-switch');
    await action('git-refresh');
    assert.equal(await cards.count(), 6);
    assert.deepEqual(await commits.allTextContents(), [small]);
    assert.equal(count(), 7);
    assert.equal(head(), missed.at(-1)[0]);
    // A standalone writer only registers the package. This active session
    // notices the appended script version and links exactly that version.
    const scriptFile = join(root, 'src', 'script.html');
    writeFileSync(scriptFile, demo + '\n<!-- script -->');
    const registration = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
      ['-B', '-X', 'utf8', resolve('scripts/project_versions.py'), '--project', root, 'register', scriptFile,
        '--title', '脚本新增预览', '--parent', 'current'], { cwd: root, encoding: 'utf8', windowsHide: true });
    assert.equal(JSON.parse(registration).gitCommit, undefined);
    const scriptVersion = await version(7);
    assert.equal(scriptVersion.gitCommit, head());
    assert.equal(git('log', '-1', '--format=%s'), '脚本新增预览');
    assert.equal(count(), 8);
    assert.deepEqual(errors, []);
    console.log(edition, 'paired Git history, draft, save, switch, builds and reopen passed');
  } catch (error) {
    console.error(edition, errors,
      await find('#pj-state, #pj-message, .pj-git-status, #co-binding-help').allTextContents());
    throw error;
  } finally {
    await app?.close();
    await close();
  }
}

for (const edition of ['full', 'lite']) await scenario(edition);
