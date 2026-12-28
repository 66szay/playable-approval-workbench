import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { gitChanges, gitHistory, gitPreview } from '../../companion/git-history.js';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'wb-git-read-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 4 }));
  const root = join(base, '试玩 工程');
  const entry = '预览/[v1]测试.html';
  const path = join(root, entry);
  mkdirSync(dirname(path), { recursive: true });
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Workbench', '-c', 'user.email=test@example.org',
    '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=empty', ...args,
  ], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  function commit(title, html) {
    if (html !== undefined) writeFileSync(path, html);
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', title);
    return git('rev-parse', 'HEAD');
  }
  return { base, root, entry, path, project: { root, entry }, git, commit };
}

test('only the project root repository is queried, even on an unborn branch or a linked checkout', async (t) => {
  const { base, root, project, git, commit } = fixture(t);
  assert.deepEqual(await gitHistory({ root: join(root, '预览') }),
    { repository: false, head: '', branch: '', commits: [] });
  await assert.rejects(gitChanges({ root: join(root, '预览') }), { code: 'GIT_NO_REPOSITORY' });
  assert.deepEqual(await gitHistory(project), { repository: true, head: '', branch: 'main', commits: [] });
  const hash = commit('首版', '<main>首版</main>');
  const linked = join(base, '临时分支');
  git('worktree', 'add', '-q', '--detach', linked, hash);
  assert.deepEqual(await gitHistory({ ...project, root: linked }, hash),
    { repository: true, head: hash, branch: 'HEAD' });
  const sibling = join(base, '副本');
  mkdirSync(sibling);
  copyFileSync(join(linked, '.git'), join(sibling, '.git'));
  await assert.rejects(gitHistory({ ...project, root: sibling }), /工作树/);
  await assert.rejects(gitChanges({ ...project, root: sibling }), /工作树/);
});

test('working tree status preserves raw paths, hides workbench data and never refreshes the index', async (t) => {
  const { root, project, path, entry, git, commit } = fixture(t);
  const staged = '已暂存 + & #1.js', untracked = '未跟踪 [一] %!.js', removed = '待删除.js';
  writeFileSync(join(root, removed), 'original');
  commit('初始提交', '<main>原件</main>');
  writeFileSync(path, 'staged');
  writeFileSync(join(root, staged), 'staged');
  mkdirSync(join(root, '.workbench'));
  writeFileSync(join(root, '.workbench', 'project.json'), '{}');
  git('add', '-A');
  mkdirSync(join(root, 'inbox'));
  writeFileSync(join(root, 'inbox', '审阅.json'), '{}');
  writeFileSync(path, 'unstaged');
  writeFileSync(join(root, untracked), 'secret contents');
  unlinkSync(join(root, removed));
  const index = join(root, '.git', 'index'), before = readFileSync(index);
  const { files, ...counts } = await gitChanges(project);
  assert.deepEqual(counts, { total: 4, staged: 2, unstaged: 2, untracked: 1, conflicts: 0 });
  assert.deepEqual(files, [
    { path: staged, code: 'A ' }, { path: removed, code: ' D' },
    { path: entry, code: 'MM' }, { path: untracked, code: '??' },
  ]);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(readFileSync(path, 'utf8'), 'unstaged');
});

test('working tree status counts all entries but returns only the first hundred paths', async (t) => {
  const { project, root } = fixture(t);
  for (let i = 0; i < 105; i++) writeFileSync(join(root, i + '.js'), 'private');
  const { files, ...counts } = await gitChanges(project);
  assert.deepEqual(counts, { total: 105, staged: 0, unstaged: 0, untracked: 105, conflicts: 0 });
  assert.equal(files.length, 100);
  assert(files.every((file) => file.code === '??' && !Object.hasOwn(file, 'content')));
});

test('working tree status reports conflicts independently of staged and unstaged changes', async (t) => {
  const { project, git, entry, commit } = fixture(t);
  commit('初始', 'original\n');
  git('switch', '-q', '-c', 'other');
  commit('侧线', 'other\n');
  git('switch', '-q', 'main');
  commit('主线', 'main\n');
  assert.throws(() => git('merge', '--no-edit', 'other'));
  assert.deepEqual(await gitChanges(project), {
    total: 1, staged: 0, unstaged: 0, untracked: 0, conflicts: 1, files: [{ path: entry, code: 'UU' }],
  });
});

test('entry blobs are limited to actual changes, with code-only titles retained in order', async (t) => {
  const { root, entry, project, path, git, commit } = fixture(t);
  const html = '\uFEFF<html>中文</html>\r\n';
  const first = commit('新手引导\n\n说明不应显示', html);
  writeFileSync(join(root, '预览', 'v测试.html'), '<main>另一包</main>');
  const small = commit('改说明 & <记录>');
  const second = commit('预览二', '<html>第二版</html>');
  const restored = commit('回到第一版', html);
  unlinkSync(path);
  const deleted = commit('移除预览');
  const rows = await gitHistory(project);
  assert.equal(rows.head, deleted);
  assert.equal(rows.branch, 'main');
  assert.deepEqual(rows.commits.map((c) => c.hash), [first, small, second, restored, deleted]);
  assert.deepEqual(rows.commits.map((c) => c.parent), ['', first, small, second, restored]);
  assert.deepEqual(rows.commits.map((c) => c.title), ['新手引导', '改说明 & <记录>', '预览二', '回到第一版', '移除预览']);
  assert(rows.commits.every((c) => Number.isFinite(Date.parse(c.at))));
  const expected = git('rev-parse', first + ':' + entry);
  assert.deepEqual(rows.commits.map((c) => c.entryBlob),
    [expected, undefined, git('rev-parse', second + ':' + entry), expected, undefined]);
  assert.deepEqual(await gitPreview(project, first), Buffer.from(html));
  assert.deepEqual(await gitPreview(project, restored), Buffer.from(html));
  await assert.rejects(gitPreview(project, small), { code: 'GIT_NO_PREVIEW' });
  await assert.rejects(gitPreview(project, deleted), { code: 'GIT_NO_PREVIEW' });
  await assert.rejects(gitPreview(project, '--all'), { code: 'INVALID_ARGUMENT' });
  assert.equal(git('status', '--porcelain'), '');
});

test('switching branches drops unreachable entries and merging an inherited blob does not duplicate it', async (t) => {
  const { project, git, commit } = fixture(t);
  const base = commit('起点', '<main>第一版</main>');
  git('switch', '-q', '-c', '侧线');
  const side = commit('分支试玩', '<main>试验</main>');
  assert.equal((await gitPreview(project, side)).toString(), '<main>试验</main>');
  git('switch', '-q', 'main');
  await assert.rejects(gitPreview(project, side), { code: 'GIT_NO_PREVIEW' });
  const other = commit('只提交说明');
  git('merge', '-q', '--no-ff', '侧线', '-m', '合并');
  const { commits } = await gitHistory(project);
  assert.equal(commits.length, 4);
  assert.equal(commits.at(-1).title, '合并');
  assert(commits.some((c) => c.hash === other));
  assert.deepEqual(commits.filter((c) => c.entryBlob).map((c) => c.hash), [base, side]);
});

test('only the latest unchanged preview may reuse the CRLF checkout, even after a code-only commit', async (t) => {
  const { project, path, commit } = fixture(t);
  const raw = '\uFEFF<main>测试\n</main>\n';
  const local = raw.replaceAll('\n', '\r\n');
  const preview = (hash) => gitPreview(project, hash, { preferWorkingTree: true });
  const first = commit('初稿', raw);
  commit('另一版', '<main>另一版</main>');
  const last = commit('恢复初稿', raw);
  commit('改说明');
  writeFileSync(path, local);
  assert.deepEqual(await gitPreview(project, last), Buffer.from(raw));
  assert.deepEqual(await preview(first), Buffer.from(raw));
  assert.deepEqual(await preview(last), Buffer.from(local));
  writeFileSync(path, local.replace('测试', '未提交'));
  assert.deepEqual(await preview(last), Buffer.from(raw));
  unlinkSync(path);
  commit('删除入口');
  writeFileSync(path, local);
  assert.deepEqual(await preview(last), Buffer.from(raw));
});

test('historical previews reject shortcut pages, stages and invalid or external HTML', async (t) => {
  const { project, commit } = fixture(t);
  const rows = [
    ['快捷页', '<meta name="playable-stage-link" content="1"><body>shortcut</body>'],
    ['阶段', '<script type="application/json" id="playable-stages">{"version":1,"defaultStage":"a",' +
      '"stages":[{"id":"a","name":"A"},{"id":"b","name":"B"}]}</script>'],
    ['工具页', '<meta name="playable-review-version" content="2">'],
    ['加载脚本', '<script src="main.js"></script>'],
    ['无效编码', Buffer.from([0xfe, 0xff])],
    ['无效内容', '非 HTML 文本'],
  ];
  for (const [title, html] of rows) commit(title, html);
  const { commits } = await gitHistory(project);
  assert.equal(commits.length, rows.length);
  for (const { hash } of commits)
    await assert.rejects(gitPreview(project, hash), { code: 'GIT_NO_PREVIEW' });
});
