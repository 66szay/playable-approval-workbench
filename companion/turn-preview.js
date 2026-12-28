import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { check, projectFile } from './common.js';
import { entryStatus, readEntry, readProjectHtml, workbenchManifest } from './project.js';
import { isStageLink, stagePreview } from '../src/source/stages.js';

function complete(file) {
  check(file, '未找到本轮试玩文件');
  const stage = stagePreview(file.html);
  check(
    /\.html?$/i.test(file.name) && !/\.standalone\.html?$/i.test(file.name) &&
      !isStageLink(file.name, file.html) && !stage.id && !stage.warning &&
      !/<meta\b[^>]*\bname\s*=\s*["']playable-review-version["']/i.test(file.html.slice(0, 8192)),
    '请提供完整作品 HTML，不能使用阶段包、快捷页或工作台页面',
  );
  return file;
}

function manifest(project) {
  if (!project.workbenchId) return null;
  const doc = workbenchManifest(project.root);
  check(doc?.id === project.workbenchId, '工程目录或清单已改变，无法关联本轮试玩', 'UNBOUND_PROJECT', 409);
  return doc;
}

// The delivery workflow uses build/验收/<sha12>/, sometimes with a title
// before the digest. Only compare immediate directory names, never scan for HTML.
const qaRoot = 'build/验收';
const qaSuffix = /(?:^|[-_])([a-f0-9]{12})$/;
function qaFolders(project) {
  try {
    const path = projectFile(project.root, qaRoot, true);
    return new Set(readdirSync(path, { withFileTypes: true })
      .filter((item) => item.isDirectory() && qaSuffix.test(item.name))
      .map((item) => item.name));
  } catch (e) {
    return e.code === 'ENOENT' ? new Set() : null;
  }
}

export function beginPreview(project) {
  const doc = manifest(project);
  return {
    entryHash: entryStatus(project)?.hash,
    known: new Set(doc?.versions.flatMap((v) => v.packages.map((p) => p.sha256))),
    folders: doc && qaFolders(project),
  };
}

// Keep the selected bytes until success. A later build may replace the path
// before turn/completed. No database writes or version changes on a failed turn.
export function attachPreview(project, turn, { path = project.entry, expectedSha256 }) {
  // A rejected replacement must not publish the previous build or silently
  // fall back to the very bytes that failed the Agent's digest check.
  turn.attachment = null;
  manifest(project);
  check(
    /\.html?$/i.test(path) && !path.split(/[\\/]/).some((part) =>
      ['..', '.workbench', '.git', 'stage-previews'].includes(part.toLowerCase())),
    '请指定工程内完整试玩的相对 HTML 路径',
  );
  const file = complete(readProjectHtml(project, path, { singleLink: true }));
  check(file.hash === expectedSha256, '试玩内容与实测摘要不一致，请重新核对文件', 'HASH_MISMATCH', 409);
  check(file.hash !== turn.entryHash, '与本轮开始时的绑定入口相同，请核对改稿后的完整作品');
  turn.attachment = file;
  return { state: 'pending', name: file.name, sha256: file.hash, bytes: file.bytes };
}

export function finishPreview(project, turn) {
  const doc = manifest(project);
  if (Object.hasOwn(turn, 'attachment')) {
    check(turn.attachment, '最后一次提交没有通过校验，请重新核对本轮完整 HTML 和摘要');
    return turn.attachment;
  }
  if (turn.concurrent) return null;
  let entryError;
  try {
    const entry = readEntry(project);
    if (entry && entry.hash !== turn.entryHash) return complete(entry);
  } catch (error) {
    entryError = error;
  }
  const build = doc && turn.edited && findBuild(project, doc, turn);
  if (!build && entryError) throw entryError;
  return build || null;
}

function findBuild(project, doc, turn) {
  // A build hook may have saved a new original without touching the bound
  // entry. A switch between existing packages must never count as a delivery.
  const version = doc.versions.find((v) => v.packages.some((p) => p.id === doc.current));
  const saved = version?.packages.find((p) => p.id === doc.current);
  if (saved && ['script', 'detected'].includes(version.kind) &&
      !turn.known.has(saved.sha256) && saved.sha256 !== turn.entryHash) {
    const file = complete(readProjectHtml(project, '.workbench/objects/' + saved.sha256,
      { name: saved.name, singleLink: true }));
    check(file.hash === saved.sha256 && file.bytes === saved.size, '本轮登记的试玩原件校验失败');
    return file;
  }

  // Isolated builds are eligible only with an unambiguous, new, digest-bound
  // folder and the exact entry basename. Never pick by size or modification time.
  if (!turn.folders || !project.entry) return null;
  const added = [...(qaFolders(project) || [])].filter((name) => !turn.folders.has(name));
  if (added.length !== 1) return null;
  const path = join(qaRoot, added[0], basename(project.entry));
  const file = readProjectHtml(project, path, { singleLink: true });
  if (!file || file.hash === turn.entryHash || turn.known.has(file.hash) ||
      !file.hash.startsWith(added[0].match(qaSuffix)[1])) return null;
  return complete(file);
}
