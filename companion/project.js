import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
  copyFileSync,
  constants,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { check, fields, privateFolder, inside, projectFile, sha, limit, object, label } from './common.js';
import { validate } from '../src/projects/model.js';
import { limits, textDecoder } from '../src/knowledge/zip.js';

export const install = fileURLToPath(new URL('../', import.meta.url));
// The portable HTML package keeps a single copy of the entry pages next to app/.
const portable = basename(resolve(install)) === 'app' && !existsSync(join(install, 'distribution'));
export const distribution = portable ? resolve(install, '..') : join(install, 'distribution');
export const defaultData = join(
  process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'),
  'PlayableWorkbench',
  'v2',
);
export const editions = { full: 'playable-workbench.html', lite: 'playable-workbench-lite.html' };

export function loadRelease() {
  const release = JSON.parse(readFileSync(join(distribution, 'release.json'), 'utf8'));
  const editionsData = {};
  for (const [key, file] of Object.entries(editions)) {
    const bytes = readFileSync(join(distribution, file));
    const hash = sha(bytes);
    check(
      hash === (key === 'full' ? release.sha256 : release.liteSha256),
      '发行文件摘要不一致，请重新构建工作台。',
    );
    editionsData[key] = { bytes, hash };
  }
  return { version: release.version, ...editionsData };
}

// Only the local launcher can register a build command. A playable, chat or MCP
// request cannot supply a program, arguments, destination, or verification script.
function loadProfile(path, managed) {
  if (!path) return {};
  check(statSync(path).size < 64 * 1024, '构建配置过大');
  const profile = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  fields(profile, ['entry', 'build', 'checks']);
  check(!managed || !profile.build, '工程构建配置包含执行命令，请在协同设置中手动选择可信的构建 JSON');
  if (profile.build) {
    const b = profile.build;
    fields(b, ['executable', 'args', 'timeoutMs']);
    check(
      b.executable === 'node' ||
        (typeof b.executable === 'string' &&
          /^(?:[a-z]:[\\/]|\/)/i.test(b.executable) &&
          existsSync(b.executable)),
      '构建程序需填写 node 或本地可执行程序的绝对路径',
    );
    b.executable = realpathSync(b.executable === 'node' ? process.execPath : b.executable);
    check(
      statSync(b.executable).isFile() && (process.platform !== 'win32' || /\.exe$/i.test(b.executable)),
      '请指定可执行程序，不支持 shell 文件',
    );
    check(
      Array.isArray(b.args) &&
        b.args.length < 64 &&
        b.args.every((a) => typeof a === 'string' && a.length <= 4096 && !a.includes('\0')),
      '构建参数必须为字符串数组',
    );
    b.timeoutMs ??= 120000;
    check(
      Number.isInteger(b.timeoutMs) && b.timeoutMs >= 1000 && b.timeoutMs <= 1800000,
      '构建超时需在 1 秒到 30 分钟之间',
    );
  }
  if (profile.checks) {
    check(Array.isArray(profile.checks) && profile.checks.length <= 24, '最多支持 24 项验收动作');
    for (const step of profile.checks) {
      check(object(step), '验收步骤格式无效');
      fields(step, ['click', 'selector', 'text']);
      if (step.click)
        check(label(step.click, 300) && !step.selector && step.text === undefined, '点击步骤仅填写 click');
      else
        check(
          label(step.selector, 300) && typeof step.text === 'string' && step.text.length <= 500,
          '文本验收需填写 selector 和 text',
        );
    }
  }
  return profile;
}

// A legacy project marker can still be opened by an explicit local launcher.
// Only a validated workbench manifest establishes a browser project identity.
export function workbenchManifest(root) {
  try {
    const file = projectFile(root, '.workbench/project.json');
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limits.manifest) return null;
    return validate(JSON.parse(textDecoder.decode(readFileSync(file))));
  } catch {
    return null;
  }
}

export function workbenchInfo(root) {
  const doc = workbenchManifest(root);
  return doc && { id: doc.id, name: doc.name };
}

function projectStorage(data, root, info) {
  const path = process.platform === 'win32' ? root.toLowerCase() : root;
  const storage = (identity) => {
    const key = sha(identity).slice(0, 20);
    const home = privateFolder(join(data, 'projects', key));
    check(!inside(home, root), '不能把协同服务数据作为开发目录');
    return { key, home };
  };
  // Preserve the original path-based database on upgrade. Reusing the folder
  // for a different manifest must not resurrect its predecessor's history.
  const original = storage(path);
  const marker = join(original.home, 'workbench.id');
  if (info && !existsSync(marker)) {
    try {
      writeFileSync(marker, info.id, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  if (existsSync(marker)) {
    const stat = lstatSync(marker);
    check(stat.isFile() && stat.size <= 96, '工程标识文件无效');
    if (readFileSync(marker, 'utf8') !== info?.id) return storage(path + '\0' + (info?.id || ''));
  }
  return original;
}

export function createProject(options = {}) {
  const data = privateFolder(resolve(options.dataDir || defaultData));
  const demo = !options.project;
  const root = demo ? privateFolder(join(data, 'demo')) : realpathSync(resolve(options.project));
  check(statSync(root).isDirectory() && !inside(root, data), '工程必须为独立目录，不能包含协同服务数据');
  const managed = !demo && existsSync(join(root, '.workbench', 'project.json'));
  const info = managed ? workbenchInfo(root) : null;
  const { key, home } = projectStorage(data, root, info);
  if (demo && !existsSync(join(root, 'approval-demo.html'))) {
    copyFileSync(
      join(install, 'examples', 'approval-demo.html'),
      join(root, 'approval-demo.html'),
      constants.COPYFILE_EXCL,
    );
  }
  if (demo && !existsSync(join(root, 'source.html'))) {
    copyFileSync(
      join(install, 'examples', 'approval-demo.html'),
      join(root, 'source.html'),
      constants.COPYFILE_EXCL,
    );
  }
  const automatic = managed && !options.profile && existsSync(join(root, 'build.json'));
  const profile = loadProfile(
    automatic ? projectFile(root, 'build.json') : options.profile,
    automatic || options.managedProfile,
  );
  const entry =
    options.entry ||
    profile.entry ||
    (demo
      ? 'approval-demo.html'
      : ['dist/index.html', 'index.html'].find((p) => existsSync(resolve(root, p))) || (managed ? 'index.html' : null));
  if (entry) {
    check(/\.html?$/i.test(entry), '项目入口需要是单文件 HTML');
    projectFile(root, entry, true);
  }
  check(!profile.build || entry, '使用构建配置时需要指定 HTML 产物入口');
  const inbox = privateFolder(options.inbox ? resolve(options.inbox) : join(managed ? root : home, 'inbox'));
  const output = privateFolder(join(home, 'candidates'));
  const build =
      profile.build ||
      (demo && entry === 'approval-demo.html'
        ? {
            executable: process.execPath,
            args: [join(install, 'companion', 'build-example.js')],
            timeoutMs: 30000,
          }
        : null),
    checks = profile.checks || [];
  return {
    id: key,
    workbenchId: info?.id ?? null,
    name: demo ? '积分练习' : info?.name ?? basename(root),
    root,
    home,
    demo,
    entry,
    inbox,
    output,
    build,
    checks,
    managed,
    canEdit: !!entry && !inside(root, install) && !inside(portable ? distribution : install, root),
  };
}

export function readProjectHtml(project, path, { name, singleLink = false } = {}) {
  const file = projectFile(project.root, path, true);
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  check(stat.isFile() && !stat.isSymbolicLink() && stat.size <= limit.html, '项目入口无效或超过 150 MB');
  check(!singleLink || stat.nlink === 1, '试玩文件不能是硬链接');
  const bytes = readFileSync(file);
  const html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  check(/<[a-z][\s\S]*>/i.test(html), '构建产物没有 HTML 内容');
  return { name: name ?? basename(file), html, hash: sha(bytes), bytes: bytes.length };
}

export function readEntry(project) {
  return project.entry ? readProjectHtml(project, project.entry) : null;
}

export function entryStatus(project) {
  try {
    const file = readEntry(project);
    if (!file) return null;
    const { name, hash, bytes } = file;
    return { name, hash, bytes };
  } catch (error) {
    return { error: error.message };
  }
}
