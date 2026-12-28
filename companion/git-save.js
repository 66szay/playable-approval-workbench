import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { check, digest, fields, sha } from './common.js';
import { readFileSync } from 'node:fs';
import { install, workbenchManifest } from './project.js';
import { validate } from '../src/projects/model.js';
import { limits } from '../src/knowledge/zip.js';

// Use the trusted, bundled CLI rather than a script from the selected project.
// Never accept executable names, refs, paths, options or commands from the page.
function bridge(executable, root, body) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [
      '-I', '-B', '-X', 'utf8', join(install, 'scripts', 'project_versions.py'),
      '--project', root, 'git-save',
    ], { cwd: install, windowsHide: true });
    let out = '', error = '';
    child.once('error', reject);
    child.stdin.on('error', () => {}); // An unavailable interpreter can close stdin early.
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { error = (error + chunk).slice(-1500); });
    child.once('close', (code) => {
      if (code) return reject(Error(error.trim() || '请安装 Python 3.10+ 后重启本机服务'));
      try {
        const result = JSON.parse(out);
        check(digest(result.stamp), 'Git 提交回执无效，请重新打开工程');
        resolve(result);
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(body);
  });
}

export async function saveGitVersion(project, data) {
  fields(data, ['id', 'init', 'stamp', 'doc', 'linkIds']);
  const { doc, init, stamp, linkIds = [] } = data;
  const old = workbenchManifest(project.root);
  check(project.canEdit && old && old.id === data.id && !old.gitDisabled && !old.archived && digest(stamp) &&
    sha(readFileSync(join(project.root, '.workbench/project.json'))) === stamp,
  '工程清单已变化，请重新打开后再保存', 'CONFLICT', 409);
  validate(doc);
  const available = new Set(old.versions.filter((v) => !v.gitCommit).map((v) => v.id));
  check(Array.isArray(linkIds) && new Set(linkIds).size === linkIds.length && linkIds.every((id) => available.has(id)),
    '只能关联当前工程中尚未关联的版本');
  check(typeof init === 'boolean' && old.id === doc.id && old.generation + 1 === doc.generation &&
    !doc.gitDisabled && !doc.archived &&
    (init || linkIds.length ? old.versions.length === doc.versions.length : old.versions.length < doc.versions.length) &&
    old.versions.every((v, i) => JSON.stringify(v) === JSON.stringify(doc.versions[i])) &&
    doc.versions.slice(old.versions.length).every((v) => !v.gitCommit),
  '仅允许为当前工程登记新增版本或初始化 Git');
  const body = JSON.stringify(data);
  check(Buffer.byteLength(body) <= limits.manifest, '工程清单过大');
  for (const exe of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    try {
      return await bridge(exe, project.root, body);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  throw Error('请安装 Python 3.10+ 并重启本机服务以同步 Git');
}
