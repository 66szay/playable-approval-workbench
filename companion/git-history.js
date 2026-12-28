import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { limits } from '../src/knowledge/zip.js';
import { isStageLink } from '../src/source/stages.js';
import { sameCheckout, validGitPreview } from './git-preview.js';
import { check, projectFile } from './common.js';

const run = promisify(execFile);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const changes = new WeakMap();

// Keep process lookup outside the selected directory. Do not inherit another
// repository, index or environment-supplied Git configuration from the launcher.
async function git(root, args, { optional = false, binary = false } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, {
    GIT_CEILING_DIRECTORIES: dirname(root),
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
  });
  try {
    const { stdout } = await run('git', [
      '--no-pager', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-C', root, ...args,
    ], {
      cwd: dirname(process.execPath), env, windowsHide: true, timeout: 30000,
      encoding: binary ? 'buffer' : 'utf8', maxBuffer: binary ? limits.file : 32 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    if (optional && error.code === 1) return error.stdout;
    check(error.code !== 'ENOENT', '请先安装 Git 并重新启动本机服务。', 'GIT_MISSING', 503);
    check(false, '读取 Git 失败，请检查本机仓库状态与访问权限。', 'GIT_FAILED', 409);
  }
}

async function repository({ root }) {
  const marker = join(root, '.git');
  const stat = await lstat(marker).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!stat) return { repository: false, head: '', branch: '' };
  // A linked worktree has a .git file, and the repository must point back
  // at that same checkout. A copied pointer must not expose a sibling project.
  if (stat.isFile()) {
    check(stat.size < 8192 && stat.nlink === 1, 'Git 工作树标识无效');
    const path = /^gitdir: (.+)$/.exec((await readFile(marker, 'utf8')).trimEnd())?.[1];
    check(path && !/^[\\/]{2}/.test(path), 'Git 工作树位置无效');
    const dir = resolve(root, path);
    const back = join(dir, 'gitdir');
    const link = await lstat(back).catch(() => null);
    check(link?.isFile() && link.size < 8192, 'Git 工作树与工程目录不匹配');
    const target = resolve(dir, (await readFile(back, 'utf8')).trimEnd());
    // Git may have expanded a Windows short user profile path (ADMINI~1).
    check(!relative(await realpath(marker), await realpath(target)), 'Git 工作树与工程目录不匹配');
  } else check(stat.isDirectory(), 'Git 管理目录不能是链接');
  const [revision, ref] = await Promise.all([
    git(root, ['rev-parse', '--show-toplevel', '--verify', '--quiet', 'HEAD^{commit}'], { optional: true }),
    git(root, ['symbolic-ref', '--quiet', 'HEAD'], { optional: true }),
  ]);
  const [directory, head = ''] = revision.trimEnd().split(/\r?\n/);
  check(directory && !relative(await realpath(directory), await realpath(root)), 'Git 仓库与当前工程目录不匹配');
  check(oid.test(head) || (!head && ref.startsWith('refs/heads/')), 'Git 当前提交无效');
  return { repository: true, head, branch: ref.trim().replace(/^refs\/heads\//, '') || 'HEAD' };
}

function previewPath({ root, entry }) {
  if (!entry) return '';
  const path = relative(root, projectFile(root, entry, true)).split(sep).join('/');
  if (!/\.html?$/i.test(path) || /\.standalone\.html?$/i.test(path) || isStageLink(path) ||
      /(?:^|\/)(?:\.git|\.workbench|stage-previews)\//i.test(path)) return '';
  return path;
}

// --sparse retains code-only commits. Combined diffs omit a merge that merely
// inherits the entry from one parent. Read raw blob ids, never run a checkout,
// text conversion, external diff, or a process per commit.
async function history(project, head, entry) {
  const args = [
    'log', '--reverse', '--topo-order', '--no-show-signature', '--no-notes', '--no-color', '--encoding=UTF-8',
    '-z', '--format=%H%x00%cI%x00%P%x00%s',
  ];
  if (entry) args.push('--full-history', '--sparse', '--raw', '-c', '--root', '--no-abbrev',
    '--no-renames', '--no-ext-diff', '--no-textconv');
  const raw = await git(project.root, [...args, head, '--', ...(entry ? [entry] : [])]);
  const fields = raw.split('\0');
  const commits = [], blobs = new Map();
  for (let i = 0; i < fields.length;) {
    const hash = fields[i++];
    if (!hash) continue;
    check(oid.test(hash) && i + 2 < fields.length, 'Git 提交记录无法识别');
    const at = fields[i++], parent = fields[i++].split(' ')[0], title = fields[i++];
    const commit = { hash, parent, at, title: title || '（无标题）' };
    commits.push(commit);
    while (/^\n?:/.test(fields[i])) {
      const diff = fields[i++].trim();
      const path = fields[i++];
      if (path !== entry) continue;
      // One leading colon, old mode and old object id per parent.
      const parents = diff.match(/^:+/)[0].length;
      const parts = diff.split(' ');
      const blob = parts.at(-2);
      if (!/^100(?:644|755)$/.test(parts[parents]) || !oid.test(blob) ||
          parts.slice(parents + 1, -2).includes(blob)) continue;
      commit.entryBlob = blob;
      blobs.set(hash, blob);
    }
  }
  const snapshot = { root: project.root, head, entry, blobs };
  changes.set(project, snapshot);
  return { commits, snapshot };
}

export async function gitHistory(project, knownHead = '') {
  const state = await repository(project);
  if (!state.head) return { ...state, commits: [] };
  if (knownHead === state.head) return state;
  const { commits } = await history(project, state.head, previewPath(project));
  return { ...state, commits };
}

// A file can have both staged and unstaged edits. Count it once in the total
// and once in each applicable column. Keep merge conflicts separate.
export async function gitChanges(project) {
  const state = await repository(project);
  check(state.repository, '工程根目录尚未初始化 Git 仓库。', 'GIT_NO_REPOSITORY', 409);
  const raw = await git(project.root, [
    '-c', 'status.submoduleSummary=false', 'status', '--porcelain=v1', '-z',
    '--untracked-files=normal', '--no-renames', '--ignore-submodules=dirty',
  ]);
  const result = { total: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, files: [] };
  for (const row of raw.split('\0')) {
    if (!row) continue;
    const code = row.slice(0, 2), path = row.slice(3);
    if (/(?:^|\/)(?:\.workbench|inbox)\//i.test(path)) continue;
    result.total++;
    if (code === '??') result.untracked++;
    else if (code.includes('U') || code === 'AA' || code === 'DD') result.conflicts++;
    else {
      if (code[0] !== ' ') result.staged++;
      if (code[1] !== ' ') result.unstaged++;
    }
    if (result.files.length < 100) result.files.push({ path, code });
  }
  return result;
}

function playable(valid) {
  check(valid, '此提交未包含可用的完整试玩 HTML。', 'GIT_NO_PREVIEW', 422);
}

// On Windows the checked out preview may have CRLF, while Git stores LF.
// Never substitute a working copy for a historical, reverted or deleted entry.
// The path-limited lookup follows the parent supplying the file after a merge.
async function checkedOutPreview(snapshot, hash, bytes) {
  const { root, head, entry } = snapshot;
  snapshot.latest ??= (await git(root, [
    'log', '-1', '--no-show-signature', '--no-notes', '--format=%H', head, '--', entry,
  ])).trim();
  if (snapshot.latest !== hash) return bytes;
  const file = projectFile(root, entry, true);
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size <= bytes.length || stat.size > limits.file) return bytes;
  const disk = await readFile(file).catch(() => null);
  if (disk?.length !== stat.size) return bytes;
  return sameCheckout(bytes, disk) ? disk : bytes;
}

export async function gitPreview(project, hash, { preferWorkingTree = false } = {}) {
  check(typeof hash === 'string' && oid.test(hash), 'Git 提交编号无效');
  const { head } = await repository(project);
  const entry = previewPath(project);
  playable(head && entry);
  // A branch switch, reset or changed build target invalidates the lookup.
  // Only an exact, reachable commit that changed the bound file can be read.
  const cached = changes.get(project);
  const snapshot = cached?.root === project.root && cached.head === head && cached.entry === entry
    ? cached : (await history(project, head, entry)).snapshot;
  const blob = snapshot.blobs.get(hash);
  playable(blob);
  const size = Number(await git(project.root, ['cat-file', '-s', blob]));
  playable(size > 0 && size <= limits.file);
  const bytes = await git(project.root, ['cat-file', 'blob', blob], { binary: true });
  playable(bytes.length === size);
  playable(validGitPreview(entry, bytes));
  return preferWorkingTree ? checkedOutPreview(snapshot, hash, bytes) : bytes;
}
