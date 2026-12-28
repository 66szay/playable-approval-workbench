import assert from 'node:assert/strict';
import test from 'node:test';
import { addVersion, orderedTree, project, setParent } from '../../src/projects/model.js';
import { versionHistory } from '../../src/projects/git-history.js';
import { projectPage } from '../../src/projects/views.js';

function commit(key, title = key) {
  return { hash: key.repeat(40), at: '2026-01-01T00:00:00Z', title };
}
function preview(doc, title, git, info = {}) {
  const v = addVersion(doc, { title, ...info }, [{ name: 'index.html', sha256: 'f'.repeat(64), size: 10 }]);
  if (git) v.gitCommit = git.hash;
  return v;
}
function render(doc, git, page = 'versions', tab = 'packages') {
  return projectPage({
    ref: { doc, git, folder: { name: doc.name } },
    cart: new Set(),
    host: { current: () => null },
    page,
    tab,
  }).body;
}

test('Git rows respect graph order and grouped snapshots even within the same second', () => {
  const doc = project({ name: '批量' });
  const commits = [...'abcde'].map((k) => commit(k));
  const start = preview(doc, '主线', commits[1]);
  preview(doc, '试验', commits[3], { parentId: start.id, branch: '试验' });
  preview(doc, '继续主线', commits[3], { parentId: start.id });
  const before = structuredClone(doc);
  const rows = versionHistory(orderedTree(doc), commits);
  assert.deepEqual(rows.map(({ v, commit }) => v?.title || commit.title), [
    'a', '主线', 'c', '试验', '继续主线', 'e',
  ]);
  assert.deepEqual(rows.filter(({ fork }) => fork).map(({ v }) => v.title), ['试验']);
  assert.deepEqual(doc, before);
});

test('Git history preserves repaired parents, cards on other branches and legacy registrations', () => {
  const doc = project({ name: '旧工程' });
  const old = preview(doc, '导入');
  old.at = '2025-01-01T00:00:00Z';
  const past = preview(doc, '旧分支', commit('b'));
  past.at = '2026-01-02T00:00:00Z';
  const current = preview(doc, '补录父版', commit('c'));
  setParent(doc, past, current.id, '修订来源');
  const rows = versionHistory(orderedTree(doc), [commit('a'), commit('c'), commit('d')]);
  assert.deepEqual(rows.map(({ v }) => v?.seq), [1, undefined, 3, undefined, 2]);
  assert.equal(rows.at(-1).commit.hash, past.gitCommit);
});

test('a commit with no preview is a searchable, escaped title only, even in an empty project', () => {
  const doc = project({ name: '历史' });
  const note = commit('a', '修复 "<img>" & 文案');
  const build = commit('b', '预览提交');
  const git = { repository: true, branch: 'dev/<x>', head: note.hash, commits: [note] };
  const empty = render(doc, git);
  assert.match(empty, /还没有试玩版本/);
  assert.match(empty, /data-match="修复 &quot;&lt;img&gt;&quot; &amp; 文案 a{40}"/);
  assert.match(empty, /<div class="pj-git-commit [^>]+>修复 &quot;&lt;img&gt;&quot; &amp; 文案<\/div>/);
  assert.doesNotMatch(empty, /<x>|<img|data-pj="(?:preview|select|fork|star)"/);

  git.commits.push(build);
  preview(doc, '游戏版', build);
  const body = render(doc, git);
  assert.equal(body.match(/class="pj-git-commit /g).length, 1);
  assert.equal(body.match(/class="pj-version-card"/g).length, 1);
  assert.match(body, /data-match="[^"]*预览提交 b{40}/);
  assert.match(body, /class="pj-trace pj-git-link" title="b{40}"><code>Git b{12}<\/code>/);
  assert.match(render(doc, git, 'versions', 'compare'), /<code>b{40}<\/code>/);
  assert.doesNotMatch(render(doc, undefined, 'versions', 'compare'), /b{40}|pj-git-link|git-refresh/);
});

test('settings offer initialization only for an available, uninitialized, active directory', () => {
  const doc = project({ name: '原有目录' });
  const git = { repository: false };
  assert.doesNotMatch(render(doc, git), /pj-git-status/);
  assert.match(render(doc, git, 'settings'), /data-pj="git-init"/);
  const problem = render(doc, { ...git, error: '<fail>' }, 'settings');
  assert.doesNotMatch(problem, /git-init|<fail>/);
  assert.match(problem, /&lt;fail&gt;/);
  assert.doesNotMatch(render(doc, undefined, 'settings'), /data-pj="git-|pj-git-status/);
  const paused = render(doc, { paused: true }, 'settings');
  assert.match(paused, /启用 Git 联动/);
  assert.doesNotMatch(paused, /git-init|git-refresh|git-changes/);
  const active = render(doc, { repository: true, changes: {
    total: 1, unstaged: 1, untracked: 0, staged: 0, conflicts: 0, files: [{code: ' M', path: '<img>.js'}],
  } }, 'settings');
  assert.match(active, /暂停 Git 联动/);
  assert.match(active, / M  &lt;img&gt;.js/);
  doc.archived = true;
  assert.doesNotMatch(render(doc, git, 'settings'), /data-pj="git-init"/);
});
